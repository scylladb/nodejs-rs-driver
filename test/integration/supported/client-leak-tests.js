"use strict";

const { assert } = require("chai");
const Client = require("../../../lib/client");
const { Token } = require("../../../lib/token");
const helper = require("../../test-helper");

const CLIENTS = 5;

/**
 * Creates and connects `CLIENTS` clients, calls `attach` on each, and drops them
 * (`attach` decides whether to call `shutdown()`). Returns the indexes of the clients that a
 * full gc did NOT collect.
 *
 * With `connectFails`, each `connect()` must reject, and `attach` runs after the rejection.
 */
async function survivors(
    attach,
    { options = helper.baseOptions, connectFails = false } = {},
) {
    const collected = new Set();
    const registry = new FinalizationRegistry((index) => collected.add(index));
    for (let i = 0; i < CLIENTS; i++) {
        await (async () => {
            const client = new Client(options);
            let error = null;
            try {
                await client.connect();
            } catch (e) {
                error = e;
            }
            assert.strictEqual(
                error !== null,
                connectFails,
                `connect() ${connectFails ? "did not fail" : `failed: ${error}`}`,
            );
            await attach(client);
            registry.register(client, i);
        })();
    }
    // No event tells when V8 has collected a client, so the 50 rounds are a budget, not a time
    // window. Each round yields one task after the GC, because V8 runs the `FinalizationRegistry`
    // callbacks, and Node.js runs the finalizers of native objects, only in a later task. A
    // finalizer can free the last reference to more objects, so a chain needs several rounds.
    for (let i = 0; i < 50; i++) {
        global.gc();
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return [...Array(CLIENTS).keys()].filter((i) => !collected.has(i));
}

/** How many of the dropped clients a full gc collected. */
async function countCollected(attach) {
    return CLIENTS - (await survivors(attach)).length;
}

/** Fails with a message that names the survivors, so that a leak is hard to miss. */
async function assertAllCollected(attach, what, survivorOptions) {
    const left = await survivors(attach, survivorOptions);
    assert.deepStrictEqual(
        left,
        [],
        `LEAK: ${left.length} of ${CLIENTS} clients were not collected after a full gc (${what}). ` +
            "A dropped Client must always be collectable: something reachable from native memory " +
            "(a cached Host, HostMap, metadata object, or a native callback) holds it.",
    );
}

describe("Client collection", function () {
    this.timeout(300000);
    const keyspace = helper.getRandomName("ks");
    const table = `${keyspace}.t`;

    before(async function () {
        await new Promise((resolve, reject) =>
            helper.ccmHelper.start(1)((err) => (err ? reject(err) : resolve())),
        );
        const setup = new Client(helper.baseOptions);
        await setup.connect();
        await helper.ddl(
            setup,
            helper.keyspaceDefinitionWithTabletsDisabled(
                setup,
                `CREATE KEYSPACE ${keyspace} WITH replication = {'class': 'NetworkTopologyStrategy', 'replication_factor': 1}`,
            ),
        );
        await helper.ddl(
            setup,
            `CREATE TABLE ${table} (id int PRIMARY KEY, v text)`,
        );
        await setup.shutdown();
    });
    after(helper.ccmHelper.remove);

    beforeEach(function () {
        if (!global.gc) {
            console.warn("Test skipped: To run this test add --expose-gc flag");
            this.skip();
        }
    });

    /**
     * Touches every part of the public API that builds or caches an object.
     *
     * RULE: a pull request that adds a public API (a method, an event, a cached object)
     * adds a line here. A cycle that this workload never reaches is a cycle that this
     * test cannot see.
     */
    async function useEverything(client) {
        const insert = `INSERT INTO ${table} (id, v) VALUES (?, ?)`;
        const select = `SELECT * FROM ${table}`;

        // Execution paths.
        await client.execute("SELECT * FROM system.local");
        await client.execute(insert, [1, "a"], { prepare: true });
        await client.execute(`${select} WHERE id = ?`, [1], { prepare: true });
        await client.batch(
            [
                { query: insert, params: [2, "b"] },
                { query: insert, params: [3, "c"] },
            ],
            { prepare: true },
        );
        await new Promise((resolve, reject) =>
            client.eachRow(
                select,
                [],
                { fetchSize: 1 },
                () => {},
                (err) => (err ? reject(err) : resolve()),
            ),
        );
        // eslint-disable-next-line no-unused-vars
        for await (const row of client.stream(select, [], { fetchSize: 1 })) {
            // Reading the rows is the whole point.
        }

        // Hosts.
        for (const host of client.hosts.values()) {
            host.address;
            host.isUp();
        }

        // Metadata, built twice: the second pass reads the caches.
        for (let pass = 0; pass < 2; pass++) {
            client.metadata.getKeyspaces();
            client.metadata.getKeyspace(keyspace);
            client.metadata.getTable(keyspace, "t");
            client.metadata.getReplicas(keyspace, "t", new Token(1n));
            client.metadata.getTokenRanges();
        }

        // A full gc in the middle: the cached objects must stay usable after it.
        global.gc();
        client.metadata.getTable(keyspace, "t");
        client.hosts.values();

        // A listener on the client itself is a plain JS cycle: it must not keep the client.
        client.on("log", () => client.keyspace);
    }

    it("expose-gc: a connected client with no use is collected", async function () {
        await assertAllCollected(() => {}, "connected, no use");
    });

    it("expose-gc: a fully used client is collected without shutdown()", async function () {
        await assertAllCollected(useEverything, "used, no shutdown()");
    });

    it("expose-gc: a fully used client is collected after shutdown()", async function () {
        await assertAllCollected(async (client) => {
            await useEverything(client);
            await client.shutdown();
        }, "used, then shutdown()");
    });

    // The next tests pin the current, wrong result: a user object that reaches the client
    // and hangs off a cached metadata object keeps the client alive forever.

    it("expose-gc: a listener on client.hosts keeps the client alive", async function () {
        const collected = await countCollected((client) => {
            client.hosts.on("add", () => client.keyspace);
        });
        assert.strictEqual(collected, 0);
    });

    it("expose-gc: a listener on a Host keeps the client alive", async function () {
        const collected = await countCollected((client) => {
            client.hosts.values()[0].on("up", () => client.keyspace);
        });
        assert.strictEqual(collected, 0);
    });

    it("expose-gc: a property of a Host keeps the client alive", async function () {
        const collected = await countCollected((client) => {
            client.hosts.values()[0].cap = () => client.keyspace;
        });
        assert.strictEqual(collected, 0);
    });

    it("expose-gc: a property of a KeyspaceMetadata keeps the client alive", async function () {
        const collected = await countCollected((client) => {
            const keyspace = client.metadata.getKeyspace("system_schema");
            keyspace.cap = () => client.keyspace;
        });
        assert.strictEqual(collected, 0);
    });

    it("expose-gc: a property of a TableMetadata keeps the client alive", async function () {
        const collected = await countCollected((client) => {
            const table = client.metadata.getTable("system_schema", "tables");
            table.cap = () => client.keyspace;
        });
        assert.strictEqual(collected, 0);
    });

    it("expose-gc: a client whose connect() failed on a wrong data center is collected", async function () {
        // The session is built, then the check of the local data center fails.
        await assertAllCollected(
            () => {},
            "connect() failed: wrong data center",
            {
                options: {
                    ...helper.baseOptions,
                    localDataCenter: "no-such-dc",
                },
                connectFails: true,
            },
        );
    });

    it("expose-gc: a client whose connect() failed on a closed port is collected", async function () {
        await assertAllCollected(() => {}, "connect() failed: closed port", {
            options: {
                ...helper.baseOptions,
                contactPoints: ["127.0.0.1:1"],
            },
            connectFails: true,
        });
    });

    it("expose-gc: a property of a pageState Buffer does not keep the client alive", async function () {
        // napi-rs converts a Buffer argument with a strong reference. The reference must end
        // with the call, so a property on the Buffer must not keep the client alive.
        await assertAllCollected(async (client) => {
            const insert = `INSERT INTO ${table} (id, v) VALUES (?, ?)`;
            await client.execute(insert, [101, "p"], { prepare: true });
            await client.execute(insert, [102, "q"], { prepare: true });
            const select = `SELECT * FROM ${table}`;
            for (const prepare of [true, false]) {
                const first = await client.execute(select, [], {
                    prepare,
                    fetchSize: 1,
                });
                const pageState = first.rawPageState;
                assert.instanceOf(pageState, Buffer);
                pageState.leakProbe = () => client.keyspace;
                await client.execute(select, [], {
                    prepare,
                    fetchSize: 1,
                    pageState,
                });
            }
        }, "property of a pageState Buffer");
    });
});
