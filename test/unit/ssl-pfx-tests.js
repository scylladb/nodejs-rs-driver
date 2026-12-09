"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { assert } = require("chai");
const Client = require("../../lib/client");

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
});
