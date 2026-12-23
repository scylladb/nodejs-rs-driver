"use strict";

const { assert } = require("chai");
const Client = require("../../../lib/client");
const { Token } = require("../../../lib/token");
const helper = require("../../test-helper");

/**
 * Runs `rounds` full GCs, and yields one task after each GC. No event tells when V8 has collected
 * an object, so the rounds are a budget, not a time window. The yield cannot be left out:
 * - A `WeakRef` keeps its target alive until the current task and its microtasks end.
 * - Node.js runs the finalizers of native objects only in a later task. A finalizer can free the
 *   last reference to more objects, so a chain needs several rounds.
 */
async function collectGarbage(rounds = 30) {
    for (let i = 0; i < rounds; i++) {
        global.gc();
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

/** A WeakRef to the value, made so that the caller keeps no strong reference to it. */
function weakRefTo(read) {
    return new WeakRef(read());
}

describe("Client metadata lifetime", function () {
    this.timeout(300000);
    let client;
    const keyspace = helper.getRandomName("ks");
    // After a DDL statement, the Rust driver awaits schema agreement, and then it refreshes the
    // metadata (`refresh_metadata_on_auto_schema_agreement`, on by default). The refresh ends when
    // the new cluster state is published, and `helper.ddl()` resolves after that. So the metadata
    // has the change at once, and the tests do not wait for it.

    before(async function () {
        await new Promise((resolve, reject) =>
            helper.ccmHelper.start(1)((err) => (err ? reject(err) : resolve())),
        );
        client = new Client(helper.baseOptions);
        await client.connect();
        await helper.ddl(
            client,
            helper.keyspaceDefinitionWithTabletsDisabled(
                client,
                `CREATE KEYSPACE ${keyspace} WITH replication = {'class': 'NetworkTopologyStrategy', 'replication_factor': 1}`,
            ),
        );
        await helper.ddl(
            client,
            `CREATE TABLE ${keyspace}.t1 (id int PRIMARY KEY)`,
        );
        await helper.ddl(
            client,
            `CREATE TABLE ${keyspace}.t2 (id int PRIMARY KEY)`,
        );
    });
    after(async function () {
        await client.shutdown();
        await new Promise((resolve) => helper.ccmHelper.remove(resolve));
    });

    function skipWithoutGc(ctx) {
        if (!global.gc) {
            console.warn("Test skipped: To run this test add --expose-gc flag");
            ctx.skip();
        }
    }

    it("expose-gc: client.hosts keeps its identity across gc(), without being held", async function () {
        skipWithoutGc(this);
        const hosts = weakRefTo(() => client.hosts);
        const keyspaces = weakRefTo(() => client.metadata.getKeyspaces());
        const table = weakRefTo(() => client.metadata.getTable(keyspace, "t1"));
        await collectGarbage();
        assert.isDefined(hosts.deref(), "HostMap was collected");
        assert.isDefined(keyspaces.deref(), "keyspaces record was collected");
        assert.isDefined(table.deref(), "Table was collected");
        assert.strictEqual(client.hosts, hosts.deref());
        assert.strictEqual(client.metadata.getKeyspaces(), keyspaces.deref());
        assert.strictEqual(
            client.metadata.getTable(keyspace, "t1"),
            table.deref(),
        );
    });

    it("expose-gc: a keyspace and its record keep their identity across gc(), without being held", async function () {
        skipWithoutGc(this);
        const keyspaceObject = weakRefTo(() =>
            client.metadata.getKeyspace(keyspace),
        );
        const tables = weakRefTo(
            () => client.metadata.getKeyspace(keyspace).tables,
        );
        await collectGarbage();
        assert.isDefined(
            keyspaceObject.deref(),
            "KeyspaceMetadata was collected",
        );
        assert.isDefined(tables.deref(), "tables record was collected");
        assert.strictEqual(
            client.metadata.getKeyspace(keyspace),
            keyspaceObject.deref(),
        );
        assert.strictEqual(
            client.metadata.getKeyspaces()[keyspace],
            keyspaceObject.deref(),
        );
        assert.strictEqual(
            client.metadata.getKeyspace(keyspace).tables,
            tables.deref(),
        );
    });

    it("expose-gc: getReplicas works after a full gc", async function () {
        skipWithoutGc(this);
        client.getReplicas(keyspace, "t1", new Token(1n));
        await collectGarbage();
        const replicas = client.getReplicas(keyspace, "t1", new Token(1n));
        assert.isAbove(replicas.length, 0);
        assert.strictEqual(replicas[0].host, client.hosts.values()[0]);
    });

    it("expose-gc: a new snapshot releases the objects of the old one", async function () {
        skipWithoutGc(this);
        const oldUnheld = weakRefTo(() =>
            client.metadata.getTable(keyspace, "t1"),
        );
        const held = client.metadata.getTable(keyspace, "t2");
        const oldHosts = weakRefTo(() => client.hosts);
        await helper.ddl(
            client,
            `CREATE TABLE ${keyspace}.t3 (id int PRIMARY KEY)`,
        );
        // The next access builds a new snapshot.
        assert.isOk(client.metadata.getTable(keyspace, "t3"));
        await collectGarbage();
        assert.isUndefined(oldUnheld.deref(), "the old Table was not released");
        assert.isUndefined(
            oldHosts.deref(),
            "the old HostMap was not released",
        );
        assert.property(held.columns, "id");
    });

    it("expose-gc: metadata stays valid after repeated DDL and gc", async function () {
        skipWithoutGc(this);
        for (let i = 0; i < 5; i++) {
            await helper.ddl(
                client,
                `CREATE TABLE ${keyspace}.s${i} (id int PRIMARY KEY)`,
            );
            const table = client.metadata.getTable(keyspace, `s${i}`);
            assert.property(table.columns, "id");
            assert.isAbove(client.hosts.length, 0);
            assert.isAbove(
                client.getReplicas(keyspace, `s${i}`, new Token(1n)).length,
                0,
            );
            assert.isDefined(client.metadata.getKeyspaces()[keyspace]);
        }
    });

    it("expose-gc: a keyspace object of an old snapshot keeps its tables record and its state", async function () {
        skipWithoutGc(this);
        const old = client.metadata.getKeyspace(keyspace);
        const record = old.tables;
        await helper.ddl(
            client,
            `CREATE TABLE ${keyspace}.o1 (id int PRIMARY KEY)`,
        );
        // This read replaces the snapshot of `old`.
        assert.isOk(client.metadata.getTable(keyspace, "o1"));
        const weak = new WeakRef(record);
        await collectGarbage();
        // `record` is held here, so it is alive. Is it still the cached one?
        assert.strictEqual(old.tables, record);
        assert.isDefined(weak.deref());
        // The first reads of `views` and `durableWrites` of `old`, after its snapshot was
        // replaced. They read the cluster state of the old snapshot.
        assert.deepEqual(old.views, {});
        assert.isTrue(old.durableWrites);
    });

    it("expose-gc: an unheld record of an old keyspace object keeps its identity", async function () {
        skipWithoutGc(this);
        const old = client.metadata.getKeyspace(keyspace);
        const weak = weakRefTo(() => old.tables);
        await helper.ddl(
            client,
            `CREATE TABLE ${keyspace}.o2 (id int PRIMARY KEY)`,
        );
        // This read replaces the snapshot of `old`.
        assert.isOk(client.metadata.getTable(keyspace, "o2"));
        await collectGarbage();
        assert.isDefined(
            weak.deref(),
            "the record of the old keyspace object was collected",
        );
        assert.strictEqual(old.tables, weak.deref());
    });
});
