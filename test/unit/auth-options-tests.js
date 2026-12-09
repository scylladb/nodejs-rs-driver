"use strict";
const { assert } = require("chai");

const Client = require("../../lib/client");
const auth = require("../../lib/auth");

const contactPoints = ["127.0.0.1"];
const localDataCenter = "dc1";

// If a native panic comes back, it aborts the whole test process.
describe("Authentication options", function () {
    describe("credentials together with an authProvider", function () {
        it("should throw when credentials have no password", function () {
            assert.throws(
                () =>
                    new Client({
                        contactPoints,
                        localDataCenter,
                        credentials: { username: "user" },
                        authProvider: new auth.NoAuthProvider(),
                    }),
                TypeError,
                /options\.credentials and options\.authProvider cannot both be set/,
            );
        });
    });
});
