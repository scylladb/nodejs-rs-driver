"use strict";

const assert = require("assert");

const WARNING_MODULE = require.resolve("../../lib/mapping/unsupported-warning");
const MAPPER_MODULE = require.resolve("../../lib/mapping/mapper");

describe("Mapper unsupported warning", function () {
    const originalEmitWarning = process.emitWarning;
    const client = { keyspace: "ks" };
    let Mapper;
    let warnings;

    beforeEach(() => {
        // The warning appears once for each loaded copy of the module, so each test needs fresh modules.
        delete require.cache[WARNING_MODULE];
        delete require.cache[MAPPER_MODULE];
        Mapper = require(MAPPER_MODULE);

        // Record the calls instead of printing the warning into the test output.
        warnings = [];
        process.emitWarning = (message, options) => {
            warnings.push({ message, options });
        };
    });

    afterEach(() => {
        process.emitWarning = originalEmitWarning;
    });

    it("should warn when a Mapper is created", () => {
        new Mapper(client, { models: { S: { tables: ["t"] } } });

        assert.strictEqual(warnings.length, 1);
        assert.match(warnings[0].message, /not supported/);
        assert.strictEqual(
            warnings[0].options.code,
            "NODEJS_RS_DRIVER_MAPPER_UNSUPPORTED",
        );
        assert.match(warnings[0].options.detail, /issues\/262/);
    });

    it("should warn only once for many Mapper instances", () => {
        for (let i = 0; i < 3; i++) {
            new Mapper(client);
        }

        assert.strictEqual(warnings.length, 1);
    });

    it("should not warn when the Mapper constructor throws", () => {
        assert.throws(() => new Mapper(null), /client must be defined/);

        assert.strictEqual(warnings.length, 0);
    });

    it("should not warn when the mapping options are invalid", () => {
        assert.throws(
            () => new Mapper(client, { models: { S: { tables: [{}] } } }),
            /Table name not specified/,
        );
        assert.strictEqual(warnings.length, 0);

        // The failed construction must not use up the warning.
        new Mapper(client);
        assert.strictEqual(warnings.length, 1);
    });
});
