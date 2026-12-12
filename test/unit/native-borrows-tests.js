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

    describe("exclusive borrows", function () {
        // It needs the borrow check of napi 3.17 or newer.
        it("should reject an exclusive borrow while a shared borrow is active", function () {
            const a = rust.testsMakeBorrowProbe(3);
            assert.throws(
                () =>
                    rust.testsBorrowProbeReenter(a, () =>
                        rust.testsBorrowProbeExclusive(a),
                    ),
                /cannot be borrowed mutably while another borrow is active/,
            );
            assert.strictEqual(rust.testsBorrowProbeExclusive(a), 3);
        });
    });

    describe("shared reference list", function () {
        it("should accept a list that holds the same External twice", function () {
            const a = rust.testsMakeBorrowProbe(4);
            const b = rust.testsMakeBorrowProbe(1);
            assert.strictEqual(rust.testsBorrowProbeSharedList([a, b, a]), 9);
        });

        it("should release the borrows when the conversion of the list fails", function () {
            const a = rust.testsMakeBorrowProbe(7);
            assert.throws(() => rust.testsBorrowProbeSharedList([a, a, {}]));
            // A shared borrow that stayed registered would block an exclusive one.
            assert.strictEqual(rust.testsBorrowProbeExclusive(a), 7);
            assert.strictEqual(rust.testsBorrowProbeSharedList([a, a]), 14);
        });
    });
});
