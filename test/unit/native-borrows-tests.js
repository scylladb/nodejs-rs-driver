"use strict";
const { assert } = require("chai");
const rust = require("../../index");

describe("Native borrows", function () {
    describe("shared borrows", function () {
        it("should accept the same External twice as shared borrows", function () {
            const probe = rust.testsMakeBorrowProbe(21);
            assert.strictEqual(
                rust.testsBorrowProbeSharedTwice(probe, probe),
                42,
            );
        });

        it("should accept the same External again when JS re-enters during a borrow", function () {
            const probe = rust.testsMakeBorrowProbe(5);
            const result = rust.testsBorrowProbeReenter(probe, () =>
                rust.testsBorrowProbeSharedTwice(probe, probe),
            );
            assert.strictEqual(result, 15);
        });
    });
});
