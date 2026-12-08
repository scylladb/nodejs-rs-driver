"use strict";

const { assert } = require("chai");
const Encoder = require("../../lib/encoder");
const types = require("../../lib/types");

const { dataTypes } = types;
const t = (code, info) => ({ code, info });
const int = t(dataTypes.int);
const text = t(dataTypes.text);
const blob = t(dataTypes.blob);

// CQL protocol v4: a negative length of a [bytes] value means null, and no bytes follow.
// A collection starts with its element count. Each element needs at least its own 4-byte length.
describe("Encoder with corrupt lengths inside collections", function () {
    const encoder = new Encoder(4, { encoding: { set: Set, map: Map } });
    const decode = (hex, type) => encoder.decode(Buffer.from(hex, "hex"), type);
    const listOfInt = t(dataTypes.list, int);
    const mapOfInt = t(dataTypes.map, [int, int]);

    it("decodes a zero-byte element as null", function () {
        // Not a bug of this change: a zero-byte value of a non-text type is null for the driver.
        assert.deepEqual(decode("0000000100000000", listOfInt), [null]);
    });

    it("throws for elements that do not fit in the bytes", function () {
        // The length -4 is null. So 3 elements need 12 bytes, and only 4 follow.
        assert.throws(
            () => decode("00000003fffffffc", listOfInt),
            TypeError,
            "Invalid element count",
        );
    });

    it("decodes a negative element length as null", function () {
        assert.deepEqual(decode("00000002fffffffcffffffff", listOfInt), [
            null,
            null,
        ]);
        assert.deepEqual(decode("00000001ffffffff", t(dataTypes.list, text)), [
            null,
        ]);
        assert.deepEqual(
            decode("00000002ffffffff0000000101", t(dataTypes.list, blob)),
            [null, Buffer.from("01", "hex")],
        );
        assert.deepEqual(
            decode("00000001fffffffc", t(dataTypes.set, int)),
            new Set([null]),
        );
    });

    it("decodes a negative map value length as null", function () {
        assert.deepEqual(
            decode("000000010000000400000001fffffffc", mapOfInt),
            new Map([[1, null]]),
        );
    });

    it("throws for a negative map key length", function () {
        assert.throws(
            () => decode("00000001fffffffcffffffff", mapOfInt),
            TypeError,
            "map key",
        );
    });

    it("throws a TypeError for a count larger than the bytes", function () {
        assert.throws(() => decode("00000005", listOfInt), TypeError);
        assert.throws(() => decode("00000005", mapOfInt), TypeError);
        assert.throws(() => decode("0000000200000000", listOfInt), TypeError);
    });

    it("throws a TypeError for a negative count", function () {
        assert.throws(() => decode("ffffffff", listOfInt), TypeError);
        assert.throws(() => decode("ffffffff", mapOfInt), TypeError);
    });

    it("rejects the payload of issue 696 at once", function () {
        // Before the fix, this payload filled the memory until the process aborted.
        const start = Date.now();
        assert.throws(() => decode("7ffffffffffffffc", listOfInt), TypeError);
        assert.throws(
            () => decode("7ffffffffffffffc", t(dataTypes.set, int)),
            TypeError,
        );
        assert.throws(() => decode("7ffffffffffffffc", mapOfInt), TypeError);
        assert.isBelow(Date.now() - start, 1000);
    });
});
