"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { assert } = require("chai");
const Client = require("../../lib/client");
const errors = require("../../lib/errors");

const fixtures = path.join(__dirname, "fixtures", "tls");
const pfx = fs.readFileSync(path.join(fixtures, "client.p12"));

// No process can listen on port 0, so a connection to it always fails, even when
// a local service uses another port. The TLS context is built before any connection
// attempt, so an error about the PFX comes from the options, not from the network.
function newClient(sslOptions) {
    return new Client({
        contactPoints: ["127.0.0.1:0"],
        localDataCenter: "dc1",
        sslOptions,
    });
}

async function connectError(sslOptions) {
    const client = newClient(sslOptions);
    try {
        await client.connect();
    } catch (e) {
        return e;
    } finally {
        await client.shutdown();
    }
    assert.fail("connect() was expected to fail");
}

describe("sslOptions.pfx", function () {
    it("loads a valid PFX Buffer", async function () {
        const err = await connectError({
            pfx,
            passphrase: "secret",
            rejectUnauthorized: false,
        });
        // The PFX parses, so connect() fails only because nothing listens.
        assert.match(err.message, /Connection refused/);
        assert.notMatch(err.message, /PKCS12|asn1/i);
    });

    it("reports a wrong passphrase", async function () {
        const err = await connectError({
            pfx,
            passphrase: "wrong",
            rejectUnauthorized: false,
        });
        // OpenSSL had to read the DER to find that the MAC does not match.
        assert.match(err.message, /mac verify failure|PKCS12/i);
        assert.notMatch(err.message, /asn1 encoding routines/);
    });

    it("rejects a passphrase with a NUL character", async function () {
        // Before the check, this made rust-openssl panic, and the panic aborted the
        // whole process. If that comes back, this test run stops.
        const err = await connectError({
            pfx,
            passphrase: "a\u0000b",
            rejectUnauthorized: false,
        });
        assert.match(err.message, /must not contain a NUL character/);
    });

    [
        ["a string", "not a buffer"],
        ["an empty string", ""],
        ["an array", [pfx]],
        ["a number", 7],
    ].forEach(([name, value]) => {
        it(`rejects ${name} with a TypeError`, function () {
            assert.throws(
                () => newClient({ pfx: value }),
                TypeError,
                /Unexpected type for pfx/,
            );
        });
    });

    // JS validation rejects these combinations in the constructor.
    // The native session config test at the end of this file covers the Rust
    // fallback, which used to abort the process.
    describe("combined with cert and key", function () {
        const cert = fs.readFileSync(path.join(fixtures, "cert.pem"));
        const key = fs.readFileSync(path.join(fixtures, "key.pem"));

        [
            ["an empty pfx", { pfx: Buffer.alloc(0), cert, key }],
            ["a pfx and an empty cert and key", { pfx, cert: "", key: "" }],
            ["a pfx and a cert and a key", { pfx, cert, key }],
        ].forEach(([name, sslOptions]) => {
            it(`rejects ${name} with an ArgumentError`, function () {
                assert.throws(
                    () => newClient(sslOptions),
                    errors.ArgumentError,
                    /Only one of \(pfx\) or \(cert with key\)/,
                );
            });
        });

        it("treats a null pfx as absent", function () {
            assert.doesNotThrow(() => newClient({ pfx: null, cert, key }));
        });

        [
            [
                "an empty cert string",
                { cert: "", key },
                /cert must not be empty/,
            ],
            [
                "an empty cert Buffer",
                { cert: Buffer.alloc(0), key },
                /cert must not be empty/,
            ],
            ["an empty key string", { cert, key: "" }, /key must not be empty/],
            [
                "an empty key Buffer",
                { cert, key: Buffer.alloc(0) },
                /key must not be empty/,
            ],
            [
                "an empty cert and an empty key",
                { cert: "", key: "" },
                /cert must not be empty/,
            ],
        ].forEach(([name, sslOptions, message]) => {
            it(`rejects ${name} with an ArgumentError`, function () {
                assert.throws(
                    () => newClient(sslOptions),
                    errors.ArgumentError,
                    message,
                );
            });
        });

        it("rejects an empty cert without a key", function () {
            assert.throws(
                () => newClient({ cert: "" }),
                errors.ArgumentError,
                /Both cert and key/,
            );
        });
    });

    it("rejects an empty pfx alone with an ArgumentError", function () {
        assert.throws(
            () => newClient({ pfx: Buffer.alloc(0) }),
            errors.ArgumentError,
            /pfx must not be empty/,
        );
    });

    describe("native session config", function () {
        it("rejects connect() when the native options have a pfx and a cert", async function () {
            const client = newClient({ rejectUnauthorized: false });
            // The JS validation prevents this state, so we force it.
            // Before the fix, this state aborted the whole process.
            client.rustOptions.sslOptions.pfx = pfx;
            client.rustOptions.sslOptions.cert = fs.readFileSync(
                path.join(fixtures, "cert.pem"),
                "utf8",
            );
            let error;
            try {
                await client.connect();
            } catch (e) {
                error = e;
            } finally {
                await client.shutdown();
            }
            assert.instanceOf(error, Error);
            assert.match(
                error.message,
                /Invalid pfx \/ cert \/ key combination/,
            );
        });
    });
});
