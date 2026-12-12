"use strict";
const { assert } = require("chai");

const Client = require("../../../../lib/client");
const helper = require("../../../test-helper");

/**
 * A table, a column and a user-defined type with the legal quoted name `__proto__`.
 *
 * In JS, an assignment to the key `__proto__` calls the prototype setter. So code that builds
 * a record of these objects by assignment does not make an own key `__proto__`.
 */
describe("Metadata of schema objects named __proto__", function () {
    this.timeout(60000);
    const setupInfo = helper.setup(1, {
        queries: [
            'CREATE TABLE "__proto__" (id int PRIMARY KEY, "__proto__" int)',
            'CREATE TYPE "__proto__" (a int)',
            "CREATE TABLE normal (id int PRIMARY KEY)",
        ],
    });

    /** Runs `use` with the metadata of a new client, so that no cache is warm. */
    async function withNewClient(use) {
        const client = new Client(helper.baseOptions);
        await client.connect();
        try {
            await use(client.metadata, setupInfo.keyspace);
        } finally {
            await client.shutdown();
        }
    }

    // Native code defines each key of a record as an own property, so the object named
    // __proto__ is an own key of its record, and the prototype stays Object.prototype.

    it("should give the tables record an own key __proto__", async function () {
        await withNewClient((metadata, keyspace) => {
            const tables = metadata.getKeyspace(keyspace).tables;
            assert.include(Object.keys(tables), "__proto__");
            assert.strictEqual(Object.getPrototypeOf(tables), Object.prototype);
        });
    });

    it("should give the types record an own key __proto__", async function () {
        await withNewClient((metadata, keyspace) => {
            const udts = metadata.getKeyspace(keyspace).udts;
            assert.include(Object.keys(udts), "__proto__");
            assert.strictEqual(Object.getPrototypeOf(udts), Object.prototype);
        });
    });

    it("should give the columns record an own key __proto__", async function () {
        await withNewClient((metadata, keyspace) => {
            const { columns } = metadata.getTable(keyspace, "__proto__");
            assert.sameMembers(Object.keys(columns), ["id", "__proto__"]);
            assert.strictEqual(
                Object.getPrototypeOf(columns),
                Object.prototype,
            );
        });
    });
});
