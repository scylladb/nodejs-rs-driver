"use strict";

const assert = require("assert");
const { Client } = require("../../main");
const { RustSession } = require("../../lib/rust-session");
const { executeConcurrent } = require("../../lib/concurrent");

describe("executeConcurrent on a client that has not connected", function () {
    const originalCreate = RustSession.create;
    let creates;
    let failConnect;

    beforeEach(function () {
        creates = 0;
        failConnect = true;
        RustSession.create = async function () {
            creates++;
            if (failConnect) {
                throw new Error("connect failed");
            }
            return {
                prepareStatement: async () => [{}, []],
                executePreparedUnpaged: async () => ({ rows: [] }),
            };
        };
    });

    afterEach(function () {
        RustSession.create = originalCreate;
    });

    function newClient() {
        return new Client({
            contactPoints: ["127.0.0.1"],
            localDataCenter: "dc1",
            logLevel: "off",
        });
    }

    async function run(client) {
        return await executeConcurrent(
            client,
            "INSERT INTO ks.t (id) VALUES (?)",
            [[1], [2]],
            { raiseOnFirstError: false },
        );
    }

    it("should report the missing connection as a TypeError", async function () {
        const client = newClient();
        const result = await run(client);
        assert.strictEqual(creates, 0);
        assert.deepStrictEqual(
            result.errors.map((e) => e.constructor),
            [TypeError, TypeError],
        );
    });
});
