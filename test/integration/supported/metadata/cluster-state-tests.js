"use strict";
const { assert } = require("chai");
const { EventEmitter } = require("events");

const rust = require("../../../../index");
const helper = require("../../../test-helper");

/**
 * The native binding of the cluster state, called directly. `lib/` calls the keyspace functions
 * only for a keyspace that the same handle has, so these error paths cannot occur through the
 * public API. This test keeps them working.
 */
describe("Cluster state binding", function () {
    this.timeout(60000);
    const setupInfo = helper.setup(1, {
        queries: ["CREATE TABLE t (id int PRIMARY KEY)"],
    });

    function session() {
        return setupInfo.client.rustClient.inner;
    }

    it("should return null for the handle of the current cluster state", function () {
        const handle = rust.sessionClusterState(session(), null);
        assert.isNotNull(handle);
        assert.isNull(rust.sessionClusterState(session(), handle));
    });

    it("should return a new handle after a schema change", async function () {
        const handle = rust.sessionClusterState(session(), null);
        // After a DDL statement, the Rust driver awaits schema agreement, and then it refreshes
        // the metadata (`refresh_metadata_on_auto_schema_agreement`, on by default). The refresh
        // ends when the new cluster state is published, and the DDL resolves after that. So the
        // current cluster state has the table, with no wait.
        await helper.ddl(
            setupInfo.client,
            "CREATE TABLE t_changed (id int PRIMARY KEY)",
        );
        const fresh = rust.sessionClusterState(session(), handle);
        assert.isNotNull(fresh);
        assert.isNotNull(
            rust.clusterStateTable(fresh, setupInfo.keyspace, "t_changed"),
        );
        // The old handle keeps the old state.
        assert.isNull(
            rust.clusterStateTable(handle, setupInfo.keyspace, "t_changed"),
        );
    });

    it("should throw for a keyspace that the cluster state does not have", function () {
        const handle = rust.sessionClusterState(session(), null);
        const missing = "no_such_keyspace";
        assert.isFalse(rust.clusterStateHasKeyspace(handle, missing));
        assert.notInclude(rust.clusterStateKeyspaceNames(handle), missing);
        const calls = {
            clusterStateDurableWrites: () =>
                rust.clusterStateDurableWrites(handle, missing),
            clusterStateStrategy: () =>
                rust.clusterStateStrategy(handle, missing),
            clusterStateTable: () =>
                rust.clusterStateTable(handle, missing, "t"),
            clusterStateTables: () => rust.clusterStateTables(handle, missing),
            clusterStateView: () => rust.clusterStateView(handle, missing, "v"),
            clusterStateViews: () => rust.clusterStateViews(handle, missing),
            clusterStateUdt: () => rust.clusterStateUdt(handle, missing, "u"),
            clusterStateUdts: () => rust.clusterStateUdts(handle, missing),
        };
        for (const [name, call] of Object.entries(calls)) {
            assert.throws(
                call,
                /Keyspace no_such_keyspace is not part of this cluster state/,
                undefined,
                name,
            );
        }
    });

    it("should throw after the release of the handle", function () {
        const handle = rust.sessionClusterState(session(), null);
        const keyspace = setupInfo.keyspace;
        const forKeyspaces = rust.clusterStateForKeyspaces(handle);
        rust.clusterStateRelease(handle);

        const calls = {
            clusterStateHosts: () => rust.clusterStateHosts(handle),
            clusterStateReplicas: () =>
                rust.clusterStateReplicas(handle, keyspace, "t", 0n),
            clusterStateHasKeyspace: () =>
                rust.clusterStateHasKeyspace(handle, keyspace),
            clusterStateKeyspaceNames: () =>
                rust.clusterStateKeyspaceNames(handle),
            clusterStateForKeyspaces: () =>
                rust.clusterStateForKeyspaces(handle),
            clusterStateDurableWrites: () =>
                rust.clusterStateDurableWrites(handle, keyspace),
            clusterStateTable: () =>
                rust.clusterStateTable(handle, keyspace, "t"),
            clusterStateTables: () => rust.clusterStateTables(handle, keyspace),
        };
        for (const [name, call] of Object.entries(calls)) {
            assert.throws(
                call,
                /The cluster state of this handle was released/,
                undefined,
                name,
            );
        }
        // A released handle is never the current state.
        assert.isNotNull(rust.sessionClusterState(session(), handle));
        // The handle for the keyspace objects keeps the state.
        assert.isNotNull(rust.clusterStateTable(forKeyspaces, keyspace, "t"));
    });

    it("should return every host when JS that runs inside clusterStateHosts releases the handle", function () {
        // `clusterStateHosts` runs JS: the `Host` constructor calls `super()`, and the
        // `EventEmitter` constructor calls the hook `EventEmitter.init`, which user code can
        // replace. That JS can read `client.hosts` again, and `RustSession` then releases the
        // handle of the old snapshot. Here the hook releases the handle directly. If native code
        // held a borrow of the state across the JS call, the release would panic, and the process
        // would abort.
        const expected = rust
            .clusterStateHosts(rust.sessionClusterState(session(), null))
            .map((host) => host.address);
        const handle = rust.sessionClusterState(session(), null);
        const originalInit = EventEmitter.init;
        let releases = 0;
        EventEmitter.init = function (...args) {
            if (releases === 0) {
                releases++;
                rust.clusterStateRelease(handle);
            }
            return originalInit.apply(this, args);
        };
        let hosts;
        try {
            hosts = rust.clusterStateHosts(handle);
        } finally {
            EventEmitter.init = originalInit;
        }
        assert.strictEqual(releases, 1);
        assert.deepEqual(
            hosts.map((host) => host.address),
            expected,
        );
        assert.throws(
            () => rust.clusterStateHosts(handle),
            /The cluster state of this handle was released/,
        );
    });

    it("should return null for a missing schema object of an existing keyspace", function () {
        const handle = rust.sessionClusterState(session(), null);
        const keyspace = setupInfo.keyspace;
        assert.isTrue(rust.clusterStateHasKeyspace(handle, keyspace));
        assert.isNotNull(rust.clusterStateTable(handle, keyspace, "t"));
        assert.isNull(rust.clusterStateTable(handle, keyspace, "missing"));
        assert.isNull(rust.clusterStateView(handle, keyspace, "missing"));
        assert.isNull(rust.clusterStateUdt(handle, keyspace, "missing"));
    });
});
