"use strict";

const assert = require("assert");
const types = require("../../lib/types");
const utils = require("../../lib/utils");

describe("BigDecimal", function () {
    const BigDecimal = types.BigDecimal;
    const hexToDecimalValues = [
        ["000000050100", "0.00256"],
        ["0000000304", "0.004"],
        ["0000000103", "0.3"],
        ["0000000303", "0.003"],
        ["0000000001", "1"],
        ["0000000203", "0.03"],
        ["0000000003", "3"],
        ["00000002ffffffff", "-0.01", true],
        ["00000002ff", "-0.01"],
        ["00000001ff", "-0.1"],
        ["00000003ffffff", "-0.001", true],
        ["00000000ff", "-1"],
        ["00000001ff01", "-25.5"],
        ["00000000ff01", "-255"],
        ["00000005d81be4cdb941364e91c67eeb", "-123456789012345678901234.56789"],
        ["0000000527e41b3246bec9b16e398115", "123456789012345678901234.56789"],
        [
            "000000090785ee10d5da46d900f4369fffffffff",
            "9999999999999999999999999999.999999999",
        ],
    ];
    const intAndScaleToString = [
        ["12345", 1, "1234.5"],
        ["12345", 2, "123.45"],
        ["12345", 4, "1.2345"],
        ["12345", 5, "0.12345"],
        ["12345", 6, "0.012345"],
        ["1", 6, "0.000001"],
        ["-1", 6, "-0.000001"],
        ["-1", 0, "-1"],
        ["-256", 3, "-0.256"],
        ["34", 0, "34"],
        ["34", 10, "0.0000000034"],
    ];
    describe("constructor", function () {
        it("should allow Number and BigInt unscaled values", function () {
            intAndScaleToString.forEach(function (item) {
                const value1 = new BigDecimal(parseInt(item[0], 10), item[1]);
                const value2 = new BigDecimal(BigInt(item[0]), item[1]);
                assert.ok(value1.equals(value2));
            });
        });
    });
    describe("fromString()", function () {
        it("should convert from string in decimal representation", function () {
            intAndScaleToString.forEach(function (item) {
                const value = new BigDecimal(BigInt(item[0]), item[1]);
                assert.ok(
                    value.equals(BigDecimal.fromString(item[2])),
                    "BigDecimals not equal for value " + item[2],
                );
            });
        });
        it("should throw a TypeError when value is not valid", function () {
            assert.throws(function () {
                BigDecimal.fromString("");
            }, TypeError);
            assert.throws(function () {
                BigDecimal.fromString(null);
            }, TypeError);
        });
    });
    describe("fromBuffer()", function () {
        it("should convert from buffer (scale + unscaledValue in BE)", function () {
            hexToDecimalValues.forEach(function (item) {
                const buffer = utils.allocBufferFromString(item[0], "hex");
                const value = BigDecimal.fromBuffer(buffer);
                assert.strictEqual(value.toString(), item[1]);
            });
        });
    });
    describe("toBuffer()", function () {
        it("should convert to buffer (scale + unscaledValue in BE)", function () {
            hexToDecimalValues.forEach(function (item) {
                const avoidConvert = item[2];
                if (avoidConvert) {
                    return;
                }
                const value = BigDecimal.toBuffer(
                    BigDecimal.fromString(item[1]),
                );
                assert.strictEqual(value.toString("hex"), item[0]);
            });
        });
    });
    describe("fromNumber()", function () {
        it("should convert from string in decimal representation", function () {
            intAndScaleToString.forEach(function (item) {
                const value = BigDecimal.fromNumber(Number(item[2]));
                assert.strictEqual(value.toNumber(), parseFloat(item[2]));
            });
        });
    });
    describe("#toString()", function () {
        it("should convert to string decimal representation", function () {
            intAndScaleToString.forEach(function (item) {
                const value = new BigDecimal(BigInt(item[0]), item[1]);
                assert.strictEqual(value.toString(), item[2]);
            });
        });
    });
    describe("#subtract()", function () {
        it("should substract the values with any scale", function () {
            [
                ["1234.5", "12.345", "1222.155"],
                ["12345", "100.00001", "12244.99999"],
                ["100.00001", "2", "98.00001"],
                ["100.01001", "2.01", "98.00001"],
                ["100", "102", "-2"],
                ["102", "100", "2"],
                ["102.1", "100.05", "2.05"],
                ["10201.00", "10201", "0.00"],
            ].forEach(function (item) {
                const first = BigDecimal.fromString(item[0]);
                const second = BigDecimal.fromString(item[1]);
                assert.strictEqual(first.subtract(second).toString(), item[2]);
                // check mutations
                assert.strictEqual(first.toString(), item[0]);
            });
        });
    });
    describe("#add()", function () {
        it("should substract the values with any scale", function () {
            [
                ["1234.5", "12.345", "1246.845"],
                ["12345", "100.00001", "12445.00001"],
                ["100.00001", "2", "102.00001"],
                ["100.01001", "2.01", "102.02001"],
                ["100", "-102", "-2"],
                ["102", "100", "202"],
                ["102.1", "100.05", "202.15"],
                ["10201.00", "-10201", "0.00"],
            ].forEach(function (item) {
                const first = BigDecimal.fromString(item[0]);
                const second = BigDecimal.fromString(item[1]);
                assert.strictEqual(first.add(second).toString(), item[2]);
                // check mutations
                assert.strictEqual(first.toString(), item[0]);
            });
        });
    });
    describe("#compare()", function () {
        it("should compare values with different scales", function () {
            [
                ["1234.5", "12.345", 1],
                ["12345", "100.00001", 1],
                ["100.00001", "2", 1],
                ["100.01001", "2.01", 1],
                ["100", "102", -1],
                ["102", "100", 1],
                ["102.1", "100.05", 1],
                ["10201.00", "10201", 0],
                ["-1.010", "-1.01", 0],
                ["-1.01", "-1.01", 0],
            ].forEach(function (item) {
                const first = BigDecimal.fromString(item[0]);
                const second = BigDecimal.fromString(item[1]);
                assert.strictEqual(first.compare(second), item[2]);
                // check mutations
                assert.strictEqual(first.toString(), item[0]);
            });
        });
    });
    // The rescale uses an exact power of ten.
    describe("values with scales that differ by 23 or more", function () {
        const zeros = "0".repeat(30);

        it("compares and adds with the right result", function () {
            const one = new BigDecimal(1, 0);
            const tiny = new BigDecimal(5, 400);
            assert.strictEqual(one.equals(new BigDecimal(0, 400)), false);
            assert.strictEqual(
                BigDecimal.fromString("1").equals(
                    BigDecimal.fromString("1." + zeros),
                ),
                true,
            );
            assert.strictEqual(
                BigDecimal.fromString("1").compare(
                    BigDecimal.fromString("1." + zeros),
                ),
                0,
            );
            assert.strictEqual(
                one.add(tiny).toString(),
                "1." + "0".repeat(399) + "5",
            );
            assert.strictEqual(
                one.subtract(tiny).toString(),
                "0." + "9".repeat(399) + "5",
            );
        });
    });
    describe("large values", function () {
        // The unscaled value has 129 bytes: 2^1024 or more.
        const bigBytes = Buffer.concat([Buffer.from([1]), Buffer.alloc(128)]);
        const big = 2n ** 1024n;

        it("toString and toJSON return for an unscaled value of 2^1024 or more", function () {
            const value = BigDecimal.fromBuffer(
                Buffer.concat([Buffer.from([0, 0, 0, 2]), bigBytes]),
            );
            const digits = big.toString();
            const expected = `${digits.slice(0, -2)}.${digits.slice(-2)}`;
            assert.strictEqual(value.toString(), expected);
            assert.strictEqual(JSON.stringify(value), `"${expected}"`);
            assert.strictEqual(value.toNumber(), Number(expected));
        });
        it("fromString reads a text of 309 digits or more", function () {
            const digits = "1" + "0".repeat(400);
            assert.ok(
                BigDecimal.fromString(digits).equals(
                    new BigDecimal(BigInt(digits), 0),
                ),
            );
            assert.ok(
                BigDecimal.fromString("-" + digits + ".5").equals(
                    new BigDecimal(BigInt("-" + digits + "5"), 1),
                ),
            );
            // toString returns for such a value too (issue 688).
            assert.strictEqual(
                BigDecimal.fromString(digits).toString(),
                digits,
            );
            assert.strictEqual(
                BigDecimal.fromString("-" + digits + ".5").toString(),
                "-" + digits + ".5",
            );
        });
        it("round-trips through a buffer", function () {
            for (const n of [big, -big, big - 1n, -big - 1n, 0n, -1n]) {
                const value = new BigDecimal(n, 7);
                const buffer = BigDecimal.toBuffer(value);
                assert.strictEqual(buffer.readInt32BE(0), 7);
                assert.ok(BigDecimal.fromBuffer(buffer).equals(value));
            }
        });
    });
    describe("number unscaled values", function () {
        it("truncates a number, and turns NaN and infinities into 0", function () {
            const text = (n) => new BigDecimal(n, 0).toString();
            assert.strictEqual(text(1.9), "1");
            assert.strictEqual(text(-1.9), "-1");
            assert.strictEqual(text(-0), "0");
            assert.strictEqual(text(NaN), "0");
            assert.strictEqual(text(Infinity), "0");
            assert.strictEqual(text(-Infinity), "0");
            assert.strictEqual(text(2 ** 70), (2n ** 70n).toString());
        });
    });
    describe("fromString() with input that is not a decimal", function () {
        // The text is not a decimal, so fromString throws. BigInt throws a SyntaxError.
        const inputs = [
            "1e5",
            "1.5E+3",
            "abc",
            "12abc",
            "1,000",
            "1.5.5",
            "1_0",
            "1 2",
            "+",
            "-",
        ];
        for (const text of inputs) {
            it(`throws a SyntaxError for ${JSON.stringify(text)}`, function () {
                assert.throws(() => BigDecimal.fromString(text), SyntaxError);
            });
        }
        it("throws a SyntaxError for a number that has an exponent or is not finite", function () {
            for (const n of [1e21, 1.5e22, -2e25, Infinity, -Infinity]) {
                assert.throws(() => BigDecimal.fromNumber(n), SyntaxError);
            }
        });
        it("throws a TypeError for an empty unscaled value", function () {
            for (const text of ["", ".", "  ", " . "]) {
                assert.throws(() => BigDecimal.fromString(text), TypeError);
            }
        });
        it("still reads valid input", function () {
            const text = (s) => BigDecimal.fromString(s).toString();
            assert.strictEqual(text("+12.5"), "12.5");
            assert.strictEqual(text("-0.001"), "-0.001");
            assert.strictEqual(text(" 12 "), "12");
            assert.strictEqual(text("12.50"), "12.50");
            assert.strictEqual(text("-007.50"), "-7.50");
            assert.strictEqual(text(".5"), "0.5");
            assert.strictEqual(text("5."), "5");
            assert.strictEqual(text("0"), "0");
            assert.strictEqual(text("0.5"), "0.5");
            assert.strictEqual(text("00012"), "12");
        });
    });
    describe("a negative scale", function () {
        it("toString adds the zeros, and toNumber is right", function () {
            const text = (u, scale) =>
                new BigDecimal(BigInt(u), scale).toString();
            assert.strictEqual(text(5, -3), "5000");
            assert.strictEqual(text(-5, -3), "-5000");
            assert.strictEqual(text(15, -2), "1500");
            assert.strictEqual(text(0, -3), "0");
            assert.strictEqual(new BigDecimal(BigInt(5), -3).toNumber(), 5000);
        });
    });
    describe("fromString() with an exponent or a radix prefix", function () {
        // TODO: BigInt reads a radix prefix, so the scale of a BigDecimal
        // (base 10) is wrong. A valid exponent is not read. Issue 690.
        it("gives a wrong value for a radix prefix", function () {
            const text = (s) => BigDecimal.fromString(s).toString();
            assert.strictEqual(text("0x10"), "16");
            assert.strictEqual(text("0x1.8"), "2.4");
            assert.strictEqual(text("0b1"), "1");
            assert.strictEqual(text("0o7"), "7");
        });
        it("throws a SyntaxError for an exponent", function () {
            for (const text of ["1E-3", ".5e1", "1e+0", "-0e5"]) {
                assert.throws(() => BigDecimal.fromString(text), SyntaxError);
            }
        });
        it("fromNumber throws a SyntaxError for the largest and smallest numbers", function () {
            for (const n of [Number.MAX_VALUE, -Number.MAX_VALUE]) {
                assert.throws(() => BigDecimal.fromNumber(n), SyntaxError);
            }
            // The value is lost: toFixed(20) cuts it.
            assert.strictEqual(
                BigDecimal.fromNumber(Number.MIN_VALUE).toString(),
                "0.00000000000000000000",
            );
        });
    });
});
