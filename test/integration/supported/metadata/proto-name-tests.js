"use strict";
const { assert } = require("chai");

const Client = require("../../../../lib/client");
const helper = require("../../../test-helper");

/**
 * A table, a column and a user-defined type with the legal quoted name `__proto__`.
 *
 * In JS, an assignment to the key `__proto__` calls the prototype setter. So code that builds
 * a record of these objects by assignment does not make an own key `__proto__`. The lookups by
 * name must find these objects in any order of the calls.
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

    it("should find the table and the type before their records are read", async function () {
        await withNewClient((metadata, keyspace) => {
            assert.isNotNull(metadata.getTable(keyspace, "__proto__"));
            assert.isNotNull(metadata.getUdt(keyspace, "__proto__"));
        });
    });

    it("should find the table after the tables record is read", async function () {
        await withNewClient((metadata, keyspace) => {
            assert.isDefined(metadata.getKeyspace(keyspace).tables);
            assert.isNotNull(metadata.getTable(keyspace, "__proto__"));
        });
    });

    it("should find the type after the types record is read", async function () {
        await withNewClient((metadata, keyspace) => {
            assert.isDefined(metadata.getKeyspace(keyspace).udts);
            assert.isNotNull(metadata.getUdt(keyspace, "__proto__"));
        });
    });

    it("should give the same table through the record and the lookup", async function () {
        await withNewClient((metadata, keyspace) => {
            const table = metadata.getTable(keyspace, "__proto__");
            const tables = metadata.getKeyspace(keyspace).tables;
            assert.strictEqual(tables["__proto__"], table);
            assert.strictEqual(metadata.getTable(keyspace, "__proto__"), table);
        });
    });
});
