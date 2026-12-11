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
        // The text is not a decimal, so fromString throws a TypeError that names the input.
        const inputs = [
            "abc",
            "12abc",
            "1,000",
            "1.5.5",
            "1_0",
            "1 2",
            "+",
            "-",
            "+-1",
            "--1",
            "1e",
            "1e+",
            "1e-",
            "e5",
            ".e5",
            "1.e",
            "1e5.5",
            "1e5e5",
            "1n",
            "Infinity",
            "NaN",
            // A radix prefix.
            "0x10",
            "0x1.8",
            "0b1",
            "0o7",
            "-0x10",
            // Digits of other scripts.
            "\u0663",
            "\uff11",
            // Other space than the ASCII one inside the text.
            "1\u00a0000",
            "1\n2",
        ];
        for (const text of inputs) {
            it(`throws a TypeError for ${JSON.stringify(text)}`, function () {
                assert.throws(
                    () => BigDecimal.fromString(text),
                    (e) =>
                        e instanceof TypeError &&
                        e.message.includes(JSON.stringify(text.trim())),
                );
            });
        }
        it("throws a TypeError for an empty unscaled value", function () {
            for (const text of ["", ".", "  ", " . "]) {
                assert.throws(() => BigDecimal.fromString(text), TypeError);
            }
        });
        it("throws a TypeError when the scale is outside the range of an int32", function () {
            for (const text of [
                "1e2147483649",
                "1e-2147483648",
                "1e99999999999",
                "1e-99999999999",
                "1e99999999999999999999999",
            ]) {
                assert.throws(() => BigDecimal.fromString(text), TypeError);
            }
        });
    });
    describe("fromString() with valid input", function () {
        // [text, unscaled value, scale]
        const cases = [
            ["123", "123", 0],
            ["+12.5", "125", 1],
            ["-0.001", "-1", 3],
            [" 12 ", "12", 0],
            ["12.50", "1250", 2],
            ["-007.50", "-750", 2],
            [".5", "5", 1],
            ["-.5", "-5", 1],
            ["5.", "5", 0],
            ["00012", "12", 0],
            ["0", "0", 0],
            ["1e5", "1", -5],
            ["1E5", "1", -5],
            ["1.5E+3", "15", -2],
            ["1E-3", "1", 3],
            [".5e1", "5", 0],
            ["5.e1", "5", -1],
            ["1e+0", "1", 0],
            ["-0e5", "0", -5],
            ["1.25e-2", "125", 4],
            ["1e0005", "1", -5],
            ["1e2147483648", "1", -2147483648],
            ["1e-2147483647", "1", 2147483647],
            ["1.5e-2147483646", "15", 2147483647],
        ];
        for (const [text, unscaled, scale] of cases) {
            it(`reads ${JSON.stringify(text)}`, function () {
                const expected = new BigDecimal(BigInt(unscaled), scale);
                assert.strictEqual(
                    BigDecimal.toBuffer(BigDecimal.fromString(text)).toString(
                        "hex",
                    ),
                    BigDecimal.toBuffer(expected).toString("hex"),
                );
            });
        }
        it("gives the value of an exponent", function () {
            const text = (s) => BigDecimal.fromString(s).toString();
            assert.strictEqual(text("1e5"), "100000");
            assert.strictEqual(text("1.5E+3"), "1500");
            assert.strictEqual(text("1E-3"), "0.001");
            assert.strictEqual(text("-2.5e-3"), "-0.0025");
        });
    });
    describe("fromNumber()", function () {
        it("is exact for a number whose text has an exponent", function () {
            const text = (n) => BigDecimal.fromNumber(n).toString();
            assert.strictEqual(text(1e21), "1" + "0".repeat(21));
            assert.strictEqual(text(1.5e22), "15" + "0".repeat(21));
            assert.strictEqual(text(-2e25), "-2" + "0".repeat(25));
            assert.strictEqual(text(1e-7), "0.0000001");
            assert.strictEqual(text(1.5e-10), "0.00000000015");
        });
        it("keeps the scale of the shortest text of the number", function () {
            const scaleOf = (n) =>
                BigDecimal.toBuffer(BigDecimal.fromNumber(n)).readInt32BE(0);
            assert.strictEqual(scaleOf(1e-7), 7);
            assert.strictEqual(scaleOf(1e21), -21);
            assert.strictEqual(scaleOf(1.25), 2);
        });
        it("keeps the largest and the smallest numbers", function () {
            for (const n of [
                Number.MAX_VALUE,
                -Number.MAX_VALUE,
                Number.MIN_VALUE,
                -Number.MIN_VALUE,
            ]) {
                assert.strictEqual(BigDecimal.fromNumber(n).toNumber(), n);
            }
        });
        it("round-trips random numbers", function () {
            const view = new DataView(new ArrayBuffer(8));
            let seed = 12345;
            const next = () => {
                seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
                return seed;
            };
            for (let i = 0; i < 2000; i++) {
                view.setUint32(0, next());
                view.setUint32(4, next());
                const n = view.getFloat64(0);
                if (!Number.isFinite(n)) {
                    continue;
                }
                assert.strictEqual(BigDecimal.fromNumber(n).toNumber(), n);
            }
        });
        it("throws a TypeError for NaN and the infinities", function () {
            for (const n of [NaN, Infinity, -Infinity]) {
                assert.throws(() => BigDecimal.fromNumber(n), TypeError);
            }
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
});
