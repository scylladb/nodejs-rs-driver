"use strict";
const { assert } = require("chai");

const rust = require("../../../../index");
const Client = require("../../../../lib/client");
const helper = require("../../../test-helper");

/**
 * With tablets, the Rust driver publishes a new cluster state each time it learns new tablets of
 * a table, so ordinary queries replace the snapshot of `client.hosts` many times. The state of a
 * replaced snapshot must be freed at once, and not wait for a GC.
 */
describe("Release of replaced cluster states", function () {
    this.timeout(120000);
    helper.setup(1, { initClient: false });
    const keyspace = helper.getRandomName("ks");
    let client;

    before(async function () {
        client = new Client(helper.baseOptions);
        await client.connect();
        try {
            await helper.ddl(
                client,
                `CREATE KEYSPACE ${keyspace} WITH replication = {'class': 'NetworkTopologyStrategy', 'replication_factor': 1} AND tablets = {'initial': 128}`,
            );
        } catch (e) {
            await client.shutdown();
            client = null;
            console.warn(`Test skipped: no tablets: ${e.message}`);
            this.skip();
        }
        await helper.ddl(
            client,
            `CREATE TABLE ${keyspace}.t (id int PRIMARY KEY, v int)`,
        );
    });

    after(async function () {
        if (client) {
            await client.shutdown();
        }
    });

    it("should keep one live state while inserts replace the snapshot", async function () {
        const insert = `INSERT INTO ${keyspace}.t (id, v) VALUES (?, ?)`;
        let hosts = client.hosts;
        // The count is for the whole process, so compare it with the count before the inserts.
        const baseline = rust.testsLiveClusterStates();
        let changes = 0;
        let maxGrowth = 0;
        for (let i = 0; i < 2000; i++) {
            await client.execute(insert, [i, i], { prepare: true });
            const current = client.hosts;
            if (current !== hosts) {
                changes++;
                hosts = current;
            }
            maxGrowth = Math.max(
                maxGrowth,
                rust.testsLiveClusterStates() - baseline,
            );
        }
        // A run with few new states would prove nothing.
        assert.isAtLeast(changes, 10, "new cluster states during the inserts");
        assert.isAtMost(maxGrowth, 0, "live states over the count before");
    });
});
