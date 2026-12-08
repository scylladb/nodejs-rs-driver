"use strict";

const { assert } = require("chai");
const Encoder = require("../../lib/encoder");
const types = require("../../lib/types");

const { dataTypes } = types;
const t = (code, info) => ({ code, info });
const int = t(dataTypes.int);
const text = t(dataTypes.text);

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

    it("moves the offset back for a negative list element length", function () {
        // BUG (696): the length -4 moves the offset back, so 3 elements fit in 4 bytes.
        assert.deepEqual(decode("00000003fffffffc", listOfInt), [
            null,
            null,
            null,
        ]);
    });

    it("decodes a negative element of a list of text as an empty string", function () {
        // BUG (696): a negative length is null, not "".
        assert.deepEqual(decode("00000001ffffffff", t(dataTypes.list, text)), [
            "",
        ]);
    });

    it("moves the offset back for a negative map key length", function () {
        // BUG (696): the length -4 of a key moves the offset back.
        assert.deepEqual(
            decode("00000001fffffffcffffffff", mapOfInt),
            new Map([[null, null]]),
        );
    });

    it("throws a RangeError of Node for a count larger than the bytes", function () {
        // BUG (696): no check of the count against the remaining bytes.
        assert.throws(() => decode("00000005", listOfInt), RangeError);
        assert.throws(() => decode("00000005", mapOfInt), RangeError);
    });

    it("throws a RangeError of Node for a negative count", function () {
        // BUG (696): no check of the sign of the count.
        assert.throws(() => decode("ffffffff", listOfInt), RangeError);
    });
});
