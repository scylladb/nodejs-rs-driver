"use strict";

const assert = require("assert");
const proxyquire = require("proxyquire").noCallThru();
const { RustSession } = require("../../lib/rust-session");
const { executeConcurrent } = require("../../lib/concurrent");

class FakeResultSet {
    constructor(raw) {
        this.rows = raw.rows;
        this.rowLength = raw.rows?.length || 0;
    }
}

const Client = proxyquire("../../lib/client", {
    "./types/result-set": FakeResultSet,
});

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
        return await executeConcurrent(client, "SELECT * FROM ks.t", [[], []], {
            raiseOnFirstError: false,
        });
    }

    it("should connect and run the items", async function () {
        failConnect = false;
        const client = newClient();
        const result = await run(client);
        assert.strictEqual(creates, 1);
        assert.deepStrictEqual(
            result.errors.map((e) => e.message),
            [],
        );
        assert.strictEqual(result.totalExecuted, 2);
    });

    it("should report the connect error for each item", async function () {
        const client = newClient();
        const result = await run(client);
        assert.strictEqual(creates, 1);
        assert.deepStrictEqual(
            result.errors.map((e) => e.message),
            ["connect failed", "connect failed"],
        );
    });

    it("should reject with the connect error when raiseOnFirstError is true", async function () {
        const client = newClient();
        await assert.rejects(
            executeConcurrent(client, "SELECT * FROM ks.t", [[], []]),
            /connect failed/,
        );
    });

    it("should connect again on the next call after a failed connect", async function () {
        const client = newClient();
        await run(client);
        assert.strictEqual(creates, 1);
        failConnect = false;
        const result = await run(client);
        assert.strictEqual(creates, 2);
        assert.deepStrictEqual(
            result.errors.map((e) => e.message),
            [],
        );
    });
});
