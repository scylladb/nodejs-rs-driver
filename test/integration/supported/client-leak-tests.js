"use strict";

const { assert } = require("chai");
const Client = require("../../../lib/client");
const { Token, minTokenRange } = require("../../../lib/token");
const loadBalancing = require("../../../lib/policies/load-balancing");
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
            `CREATE TYPE ${keyspace}.addr (street text, zip int)`,
        );
        await helper.ddl(
            setup,
            `CREATE TABLE ${table} (id int PRIMARY KEY, v text, a frozen<addr>)`,
        );
        await helper.ddl(
            setup,
            `CREATE MATERIALIZED VIEW ${keyspace}.mv AS SELECT * FROM ${table} WHERE v IS NOT NULL AND id IS NOT NULL PRIMARY KEY (v, id)`,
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

    /**
     * Every object that `client.hosts` and `client.metadata` hand out, for every path: the hosts
     * graph, every keyspace with its records, the direct lookups, the replicas and the token
     * ranges.
     *
     * RULE: a pull request that adds a getter or a lookup that hands out a metadata object adds
     * it here. The class test taints only what this function returns, so a native root on any
     * other path passes it.
     */
    function everything(client) {
        const metadata = client.metadata;
        const roots = [];
        const hosts = client.hosts;
        roots.push(hosts, hosts.values(), hosts.keys(), hosts.inspect());
        for (const host of hosts.values()) {
            roots.push(host, host.address, host.hostId);
        }
        const all = metadata.getKeyspaces();
        roots.push(all);
        for (const name of Object.keys(all)) {
            const ks = all[name];
            roots.push(ks, ks.strategy, ks.tables, ks.views, ks.udts);
        }
        roots.push(
            metadata.getKeyspace(keyspace),
            metadata.getTable(keyspace, "t"),
            metadata.getUdt(keyspace, "addr"),
            metadata.getMaterializedView(keyspace, "mv"),
            metadata.getReplicas(keyspace, "t", new Token(1n)),
            client.getReplicas(keyspace, "t", new Token(1n)),
            metadata.getTokenRanges(),
        );
        return roots;
    }

    /**
     * The `Token` that `lib/token.ts` keeps at module level, for the ranges of a ring with one
     * token. It is plain JS, not a cache of a client: a property on it holds the last client, on
     * any build. So the walk below skips it.
     *
     * Such a module-level cache in `lib/` is a leak class of its own: no native check sees it,
     * and this test sees it only through the objects that it taints. So before you add a second
     * skip, check that the object is not a cache of a client.
     */
    const moduleMinToken = minTokenRange().start;

    /**
     * Sets a property that holds `client` on every extensible object that `roots` reach, and a
     * listener on every emitter. Returns how many objects it changed, so that a test can check
     * that the walk reached them.
     */
    function taint(roots, client) {
        const seen = new Set();
        const stack = [...roots];
        let tainted = 0;
        while (stack.length) {
            const object = stack.pop();
            if (
                object === null ||
                typeof object !== "object" ||
                object === client ||
                object === moduleMinToken ||
                seen.has(object)
            ) {
                continue;
            }
            seen.add(object);
            if (Object.isExtensible(object)) {
                object.leakProbe = () => client.keyspace;
                tainted++;
            }
            if (
                typeof object.on === "function" &&
                typeof object.emit === "function"
            ) {
                object.on("leakProbe", () => client.keyspace);
            }
            if (object instanceof Map || object instanceof Set) {
                stack.push(...object.values());
                if (object instanceof Map) {
                    stack.push(...object.keys());
                }
            }
            for (const key of Reflect.ownKeys(object)) {
                const descriptor = Object.getOwnPropertyDescriptor(object, key);
                if (descriptor && "value" in descriptor) {
                    stack.push(descriptor.value);
                }
            }
        }
        return tainted;
    }

    // The next tests pin the current, wrong result too: the native caches keep these objects
    // behind strong references, so no client is collected.

    it("expose-gc: a client is not collected when every metadata object holds it", async function () {
        let tainted = 0;
        const collected = await countCollected((client) => {
            tainted += taint(everything(client), client);
        });
        assert.strictEqual(collected, 0);
        // Each client has hundreds of metadata objects. A walk that reached only a few would
        // prove nothing.
        assert.isAbove(tainted / CLIENTS, 500);
    });

    it("expose-gc: a WeakMap entry keyed by a metadata object keeps the client alive", async function () {
        const weakMap = new WeakMap();
        const collected = await countCollected((client) => {
            weakMap.set(client.hosts, client);
            weakMap.set(client.hosts.values()[0], client);
            weakMap.set(client.metadata.getKeyspace(keyspace), client);
            weakMap.set(client.metadata.getTable(keyspace, "t"), client);
        });
        assert.strictEqual(collected, 0);
    });

    it("expose-gc: LegacyDefaultLoadBalancingPolicy.init keeps the client alive", async function () {
        const collected = await countCollected(async (client) => {
            const policy = new loadBalancing.LegacyDefaultLoadBalancingPolicy({
                localDc: "dc1",
            });
            await new Promise((resolve, reject) =>
                policy.init(client, client.hosts, (err) =>
                    err ? reject(err) : resolve(),
                ),
            );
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
