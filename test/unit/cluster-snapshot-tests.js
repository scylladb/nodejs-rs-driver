"use strict";
const { assert } = require("chai");
const sinon = require("sinon");
const { SocketAddress } = require("net");

const rust = require("../../index");
const { Host } = require("../../lib/host");
const { ClusterSnapshot } = require("../../lib/metadata/cluster-snapshot");
const { KeyspaceMetadata } = require("../../lib/metadata/keyspace-metadata");
const { RustSession } = require("../../lib/rust-session");

/**
 * The JS caches of the cluster metadata, over a fake binding. Each test replaces the native
 * functions that it needs, so that it can count the calls. A handle is a plain object here,
 * because only the fake functions read it.
 */

/** A real `Host` with the address 10.0.0.<index + 1> and a host id of bytes `index + 1`. */
function makeHost(index) {
    const address = new SocketAddress({
        address: `10.0.0.${index + 1}`,
        port: 9042,
    });
    return new Host(address, "dc1", "rack1", Buffer.alloc(16, index + 1), null);
}

/**
 * A `RustSession` over a fake native session. `RustSession` reads `inner` only to pass it to
 * the binding, so the metadata calls need no encoder.
 */
function makeSession() {
    return new RustSession({}, null, null);
}

describe("ClusterSnapshot", function () {
    /** The fake of `clusterStateForKeyspaces`. Each call gives a new fake handle. */
    let forKeyspaces;
    /** The fake of `clusterStateRelease`. */
    let release;

    beforeEach(function () {
        forKeyspaces = sinon
            .stub(rust, "clusterStateForKeyspaces")
            .callsFake(() => ({}));
        release = sinon.stub(rust, "clusterStateRelease");
    });

    afterEach(function () {
        sinon.restore();
    });

    describe("change check of RustSession", function () {
        it("should build the hosts once while the cluster state does not change", function () {
            const first = {};
            const state = sinon.stub(rust, "sessionClusterState").returns(null);
            state.onCall(0).returns(first);
            const build = sinon
                .stub(rust, "clusterStateHosts")
                .callsFake(() => [makeHost(0), makeHost(1)]);
            const session = makeSession();

            const hosts = session.getAllHosts();
            assert.strictEqual(session.getAllHosts(), hosts);
            assert.strictEqual(session.getAllHosts(), hosts);

            assert.strictEqual(build.callCount, 1);
            assert.strictEqual(state.callCount, 3);
            assert.isUndefined(state.getCall(0).args[1]);
            assert.strictEqual(state.getCall(1).args[1], first);
            assert.strictEqual(state.getCall(2).args[1], first);
        });

        it("should build new objects for a new cluster state", function () {
            const first = {};
            const second = {};
            const state = sinon.stub(rust, "sessionClusterState").returns(null);
            state.onCall(0).returns(first);
            state.onCall(2).returns(second);
            sinon
                .stub(rust, "clusterStateHosts")
                .callsFake(() => [makeHost(0)]);
            sinon.stub(rust, "clusterStateHasKeyspace").returns(true);
            const session = makeSession();

            const hosts = session.getAllHosts();
            const keyspace = session.getKeyspaceMetadata("ks");
            assert.strictEqual(state.getCall(1).args[1], first);

            const newHosts = session.getAllHosts();
            assert.notStrictEqual(newHosts, hosts);
            assert.notStrictEqual(session.getKeyspaceMetadata("ks"), keyspace);
            assert.strictEqual(state.getCall(3).args[1], second);
            assert.isTrue(release.calledOnceWithExactly(first));
        });

        it("should release the handle of each replaced snapshot", function () {
            const first = {};
            const second = {};
            const third = {};
            const state = sinon.stub(rust, "sessionClusterState").returns(null);
            state.onCall(0).returns(first);
            state.onCall(1).returns(second);
            state.onCall(3).returns(third);
            sinon
                .stub(rust, "clusterStateHosts")
                .callsFake(() => [makeHost(0)]);
            sinon.stub(rust, "clusterStateHasKeyspace").returns(true);
            const durableWrites = sinon
                .stub(rust, "clusterStateDurableWrites")
                .returns(true);
            const session = makeSession();

            // A snapshot that read hosts only.
            session.getAllHosts();
            assert.strictEqual(release.callCount, 0);
            // A snapshot that made a keyspace object.
            const keyspace = session.getKeyspaceMetadata("ks");
            assert.isTrue(release.calledOnceWithExactly(first));
            session.getAllHosts();
            assert.strictEqual(release.callCount, 1);
            session.getAllHosts();
            assert.strictEqual(release.callCount, 2);
            assert.strictEqual(release.getCall(1).args[0], second);

            // The keyspace object of the released snapshot reads its own handle.
            assert.isTrue(keyspace.durableWrites);
            assert.isTrue(forKeyspaces.calledOnceWithExactly(second));
            assert.strictEqual(
                durableWrites.getCall(0).args[0],
                forKeyspaces.getCall(0).returnValue,
            );
        });

        it("should look up a keyspace once while the cluster state does not change", function () {
            sinon
                .stub(rust, "sessionClusterState")
                .returns(null)
                .onCall(0)
                .returns({});
            const has = sinon
                .stub(rust, "clusterStateHasKeyspace")
                .callsFake((handle, name) => name === "ks");
            const session = makeSession();

            const keyspace = session.getKeyspaceMetadata("ks");
            assert.instanceOf(keyspace, KeyspaceMetadata);
            assert.strictEqual(session.getKeyspaceMetadata("ks"), keyspace);
            assert.isNull(session.getKeyspaceMetadata("other"));
            assert.strictEqual(has.callCount, 2);
        });
    });

    describe("hosts and replicas", function () {
        it("should map each replica position to the host at that position", function () {
            const hosts = [makeHost(0), makeHost(1), makeHost(2)];
            sinon.stub(rust, "clusterStateHosts").returns(hosts);
            const replicas = sinon
                .stub(rust, "clusterStateReplicas")
                .returns([2, 5, 0, 1]);
            const handle = {};
            const snapshot = new ClusterSnapshot(handle);

            const result = snapshot.replicas("ks", "t", 7n);

            assert.deepStrictEqual(replicas.getCall(0).args, [
                handle,
                "ks",
                "t",
                7n,
            ]);
            assert.lengthOf(result, 2);
            assert.strictEqual(result[0].host, hosts[2]);
            assert.strictEqual(result[0].shard, 5);
            assert.strictEqual(result[1].host, hosts[0]);
            assert.strictEqual(result[1].shard, 1);
        });

        it("should give the replicas the hosts of the HostMap", function () {
            const build = sinon
                .stub(rust, "clusterStateHosts")
                .callsFake(() => [makeHost(0), makeHost(1), makeHost(2)]);
            sinon.stub(rust, "clusterStateReplicas").returns([1, 0]);
            const snapshot = new ClusterSnapshot({});

            const hostMap = snapshot.hostMap();
            const [replica] = snapshot.replicas("ks", "t", 0n);

            assert.strictEqual(build.callCount, 1);
            assert.strictEqual(forKeyspaces.callCount, 0);
            assert.strictEqual(replica.host, hostMap.values()[1]);
            assert.strictEqual(hostMap.get(replica.host.hostId), replica.host);
        });

        it("should give an empty array for no replicas", function () {
            sinon.stub(rust, "clusterStateHosts").returns([makeHost(0)]);
            sinon.stub(rust, "clusterStateReplicas").returns([]);
            const snapshot = new ClusterSnapshot({});

            assert.deepStrictEqual(snapshot.replicas("ks", "t", 0n), []);
        });
    });

    describe("keyspaces", function () {
        it("should return the keyspace of a lookup in the record", function () {
            sinon.stub(rust, "clusterStateHasKeyspace").returns(true);
            sinon.stub(rust, "clusterStateKeyspaceNames").returns(["a", "b"]);
            const snapshot = new ClusterSnapshot({});

            const a = snapshot.keyspace("a");
            const record = snapshot.keyspaces();

            assert.deepStrictEqual(Object.keys(record), ["a", "b"]);
            assert.strictEqual(record.a, a);
            assert.instanceOf(record.b, KeyspaceMetadata);
            assert.strictEqual(snapshot.keyspace("b"), record.b);
            assert.strictEqual(snapshot.keyspaces(), record);
        });

        it("should make a miss final after the record is built", function () {
            const has = sinon
                .stub(rust, "clusterStateHasKeyspace")
                .returns(true);
            const names = sinon
                .stub(rust, "clusterStateKeyspaceNames")
                .returns(["a"]);
            const snapshot = new ClusterSnapshot({});

            snapshot.keyspaces();
            assert.isNull(snapshot.keyspace("missing"));
            assert.isNull(snapshot.keyspace("constructor"));

            assert.strictEqual(has.callCount, 0);
            assert.strictEqual(names.callCount, 1);
        });

        it("should give all keyspace objects one keyspace handle", function () {
            const handle = {};
            sinon.stub(rust, "clusterStateHasKeyspace").returns(true);
            sinon.stub(rust, "clusterStateKeyspaceNames").returns(["a", "b"]);
            const table = sinon.stub(rust, "clusterStateTable").returns(null);
            const snapshot = new ClusterSnapshot(handle);

            snapshot.keyspace("a").getTable("t");
            snapshot.keyspaces().b.getTable("t");

            assert.isTrue(forKeyspaces.calledOnceWithExactly(handle));
            const keyspaceHandle = forKeyspaces.getCall(0).returnValue;
            assert.notStrictEqual(keyspaceHandle, handle);
            assert.strictEqual(table.getCall(0).args[0], keyspaceHandle);
            assert.strictEqual(table.getCall(1).args[0], keyspaceHandle);
        });
    });
});

describe("KeyspaceMetadata", function () {
    afterEach(function () {
        sinon.restore();
    });

    const KINDS = [
        {
            kind: "tables",
            one: "getTable",
            buildOne: "clusterStateTable",
            buildAll: "clusterStateTables",
        },
        {
            kind: "views",
            one: "getMaterializedView",
            buildOne: "clusterStateView",
            buildAll: "clusterStateViews",
        },
        {
            kind: "udts",
            one: "getUdt",
            buildOne: "clusterStateUdt",
            buildAll: "clusterStateUdts",
        },
    ];

    for (const { kind, one, buildOne, buildAll } of KINDS) {
        describe(kind, function () {
            it("should make a miss final after the record is built", function () {
                const single = sinon.stub(rust, buildOne).returns(null);
                const all = sinon
                    .stub(rust, buildAll)
                    .callsFake(() => ({ x: { name: "x" }, y: { name: "y" } }));
                const keyspace = new KeyspaceMetadata({}, "ks");

                const record = keyspace[kind];
                assert.isNull(keyspace[one]("missing"));
                assert.isNull(keyspace[one]("constructor"));
                assert.strictEqual(keyspace[one]("x"), record.x);
                assert.strictEqual(keyspace[kind], record);

                assert.strictEqual(single.callCount, 0);
                assert.strictEqual(all.callCount, 1);
            });

            it("should find an own key __proto__ of the record", function () {
                const single = sinon.stub(rust, buildOne).returns(null);
                // JSON.parse makes an own key __proto__, as the native records do.
                sinon
                    .stub(rust, buildAll)
                    .callsFake(() =>
                        JSON.parse(
                            '{"__proto__": {"name": "p"}, "x": {"name": "x"}}',
                        ),
                    );
                const keyspace = new KeyspaceMetadata({}, "ks");

                const record = keyspace[kind];
                assert.include(Object.keys(record), "__proto__");
                assert.strictEqual(
                    keyspace[one]("__proto__"),
                    record["__proto__"],
                );
                assert.deepEqual(keyspace[one]("__proto__"), { name: "p" });
                assert.strictEqual(single.callCount, 0);
            });

            it("should keep an object of a lookup when it builds the record", function () {
                const early = { name: "x" };
                const single = sinon
                    .stub(rust, buildOne)
                    .callsFake((handle, keyspace, name) =>
                        name === "x" ? early : null,
                    );
                sinon.stub(rust, buildAll).callsFake(() => ({
                    x: { name: "x, built again" },
                    y: { name: "y" },
                }));
                const handle = {};
                const keyspace = new KeyspaceMetadata(handle, "ks");

                assert.strictEqual(keyspace[one]("x"), early);
                assert.strictEqual(keyspace[one]("x"), early);
                // A miss before the record is not final: the next lookup asks again.
                assert.isNull(keyspace[one]("y_later"));
                assert.isNull(keyspace[one]("y_later"));
                assert.deepStrictEqual(single.getCall(0).args, [
                    handle,
                    "ks",
                    "x",
                ]);
                assert.strictEqual(single.callCount, 3);

                const record = keyspace[kind];
                assert.strictEqual(record.x, early);
                assert.strictEqual(keyspace[one]("y"), record.y);
                assert.strictEqual(single.callCount, 3);
            });
        });
    }

    it("should read the strategy and durable writes once", function () {
        const strategy = { kind: "fake" };
        const readStrategy = sinon
            .stub(rust, "clusterStateStrategy")
            .returns(strategy);
        // false is a value to cache, not a missing one.
        const readDurableWrites = sinon
            .stub(rust, "clusterStateDurableWrites")
            .returns(false);
        const keyspace = new KeyspaceMetadata({}, "ks");

        assert.strictEqual(keyspace.strategy, strategy);
        assert.strictEqual(keyspace.strategy, strategy);
        assert.isFalse(keyspace.durableWrites);
        assert.isFalse(keyspace.durableWrites);

        assert.strictEqual(readStrategy.callCount, 1);
        assert.strictEqual(readDurableWrites.callCount, 1);
    });
});
