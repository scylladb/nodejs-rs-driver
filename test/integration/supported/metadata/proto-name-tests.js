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

    // The next tests pin the current, wrong result: native code sets each key of a record by
    // assignment, so the object named __proto__ becomes the prototype of its record, and the
    // record gets no own key of this name.

    it("should give the tables record no own key __proto__", async function () {
        await withNewClient((metadata, keyspace) => {
            const tables = metadata.getKeyspace(keyspace).tables;
            assert.notInclude(Object.keys(tables), "__proto__");
            assert.notStrictEqual(
                Object.getPrototypeOf(tables),
                Object.prototype,
            );
        });
    });

    it("should give the types record no own key __proto__", async function () {
        await withNewClient((metadata, keyspace) => {
            const udts = metadata.getKeyspace(keyspace).udts;
            assert.notInclude(Object.keys(udts), "__proto__");
            assert.notStrictEqual(
                Object.getPrototypeOf(udts),
                Object.prototype,
            );
        });
    });

    it("should give the columns record no own key __proto__", async function () {
        await withNewClient((metadata, keyspace) => {
            const { columns } = metadata.getTable(keyspace, "__proto__");
            assert.deepEqual(Object.keys(columns), ["id"]);
            assert.notStrictEqual(
                Object.getPrototypeOf(columns),
                Object.prototype,
            );
        });
    });
});
