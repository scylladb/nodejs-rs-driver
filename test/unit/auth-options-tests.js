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

    describe("PlainTextAuthProvider with a missing credential", function () {
        const message =
            /PlainTextAuthProvider username and password must be a string/;

        const cases = {
            "both are unset": [],
            "the password is missing": ["user"],
            "the username is undefined": [undefined, "password"],
            "the password is null": ["user", null],
            "the password is not a string": ["user", 123],
            "the username is not a string": [123, "password"],
        };
        for (const [name, args] of Object.entries(cases)) {
            it(`should throw when ${name}`, function () {
                assert.throws(
                    () =>
                        new Client({
                            contactPoints,
                            localDataCenter,
                            authProvider: new auth.PlainTextAuthProvider(
                                ...args,
                            ),
                        }),
                    TypeError,
                    message,
                );
            });
        }
    });
    describe("native session config", function () {
        it("should reject connect() when the native options have a username but no password", async function () {
            const client = new Client({ contactPoints, localDataCenter });
            // The JS validation prevents this state, so we force it.
            client.rustOptions.credentialsUsername = "user";
            client.rustOptions.credentialsPassword = undefined;
            let error;
            try {
                await client.connect();
            } catch (e) {
                error = e;
            }
            assert.instanceOf(error, Error);
            assert.match(
                error.message,
                /Both username and password must be provided/,
            );
        });
    });
});
