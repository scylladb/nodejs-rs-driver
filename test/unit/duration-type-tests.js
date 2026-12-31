"use strict";
const assert = require("assert");
const util = require("util");
const types = require("../../lib/types");
const utils = require("../../lib/utils");
const { GrowableBuffer } = require("../../lib/growable-buffer");
const Duration = types.Duration;
const Long = types.Long;

const values = [
    // [ Duration representation, hex value, standard format, ISO 8601, ISO 8601 Week
    [new Duration(0, 0, Long.fromNumber(1)), "000002", "1ns"],
    [new Duration(0, 0, Long.fromNumber(128)), "00008100", "128ns"],
    [new Duration(0, 0, Long.fromNumber(2)), "000004", "2ns"],
    [new Duration(0, 0, Long.fromNumber(256)), "00008200", "256ns"],
    [new Duration(0, 0, Long.fromNumber(33001)), "0000c101d2", "33us1ns"],
    [new Duration(0, 0, Long.fromNumber(-1)), "000001", "-1ns"],
    [new Duration(0, 0, Long.fromNumber(-33001)), "0000c101d1", "-33µs1ns"],
    [new Duration(0, 0, Long.fromNumber(0)), "000000"],
    [
        new Duration(0, 0, Long.fromNumber(2251799813685279)),
        "0000fe1000000000003e",
    ],
    [new Duration(-1, -1, Long.fromNumber(-1)), "010101", "-1mo1d1ns"],
    [new Duration(2, 15, Long.ZERO), "041e00", "2mo15d", "P2M15D"],
    [new Duration(0, 14, Long.ZERO), "001c00", "14d", "P14D", "P2W"],
    [new Duration(1, 1, Long.fromNumber(1)), "020202", "1mo1d1ns"],
    [new Duration(257, 0, Long.fromNumber(0)), "82020000", "21y5mo", "P21Y5M"],
    [
        new Duration(0, 2, Long.fromNumber(120000000000)),
        "0004f837e11d6000",
        "2d2m",
        "P2DT2M",
    ],
    [
        new Duration(0, 0, Long.fromString("9223372036854775805")),
        "0000fffffffffffffffffa",
    ],
    [
        new Duration(0, 0, Long.fromString("-9223372036854775808")),
        "0000ffffffffffffffffff",
    ],
    [
        new Duration(0, 0, Long.fromString("9223372036854775807")),
        "0000fffffffffffffffffe",
    ],
    [
        new Duration(0, 0, Long.fromString("-9223372036854775")),
        "0000fe4189374bc6a7ed",
    ],
];

describe("Duration", function () {
    describe("#toBuffer()", function () {
        it("should represent the values in vint encoding", function () {
            values.forEach(function (item) {
                assert.strictEqual(item[0].toBuffer().toString("hex"), item[1]);
            });
        });
    });
    describe("#appendTo()", function () {
        const durations = [
            ...values.map((item) => item[0]),
            // The largest and the smallest durations: 19 bytes.
            new Duration(2147483647, 2147483647, BigInt("9223372036854775807")),
            new Duration(
                -2147483648,
                -2147483648,
                -BigInt("9223372036854775808"),
            ),
        ];

        it("writes the bytes of toBuffer when the buffer has room for the largest duration", function () {
            for (const duration of durations) {
                const out = new GrowableBuffer(64);
                const end = duration.appendTo(out, 5);
                assert.strictEqual(out.buffer.length, 64);
                assert.strictEqual(
                    out.buffer.toString("hex", 5, end),
                    duration.toBuffer().toString("hex"),
                );
            }
        });

        it("writes the bytes of toBuffer when only these bytes fit", function () {
            for (const duration of durations) {
                const bytes = duration.toBuffer();
                const out = new GrowableBuffer(32);
                const start = 32 - bytes.length;
                const end = duration.appendTo(out, start);
                assert.strictEqual(end, 32);
                assert.strictEqual(out.buffer.length, 32);
                assert.strictEqual(
                    out.buffer.toString("hex", start, end),
                    bytes.toString("hex"),
                );
            }
        });

        it("grows the buffer only by the bytes of the duration", function () {
            // In a values frame, the count (2 bytes), a blob cell (4 + 65,509 bytes)
            // and the length of the duration cell (4 bytes) end at byte 65,519.
            const out = new GrowableBuffer(65536);
            const end = new Duration(0, 0, 0).appendTo(out, 65519);
            assert.strictEqual(end, 65522);
            assert.strictEqual(out.buffer.length, 65536);
        });

        it("grows the buffer, and keeps the bytes before the offset", function () {
            for (const duration of durations) {
                const out = new GrowableBuffer(4);
                out.buffer.write("abc", 0, "latin1");
                const end = duration.appendTo(out, 3);
                assert.strictEqual(out.buffer.toString("latin1", 0, 3), "abc");
                assert.strictEqual(
                    out.buffer.toString("hex", 3, end),
                    duration.toBuffer().toString("hex"),
                );
            }
        });
    });
    describe("fromBuffer()", function () {
        it("should decode the vint values", function () {
            values.forEach(function (item) {
                assertDurationEqual(
                    Duration.fromBuffer(
                        utils.allocBufferFromString(item[1], "hex"),
                    ),
                    item[0],
                    item[1],
                );
            });
        });
    });
    describe("fromString()", function () {
        [
            ["should parse standard format", 2],
            ["should parse ISO 8601 format", 3],
            ["should parse ISO 8601 week format", 4],
        ].forEach(function (testInfo) {
            it(testInfo[0], function () {
                const index = testInfo[1];
                values.forEach(function (item) {
                    if (!item[index]) {
                        return;
                    }
                    assertDurationEqual(
                        Duration.fromString(item[index]),
                        item[0],
                        item[index],
                    );
                });
            });
        });
        it("should throw TypeError for invalid strings", function () {
            [
                "-PP",
                "-P15",
                "P17-13-50T22:00:00",
                "P7-13-50T22:00:00",
                "PW",
                "-PW",
                "-PTW",
            ].forEach(function (testInfo) {
                const expectedError = testInfo.startsWith("-")
                    ? testInfo.substr(1)
                    : testInfo;
                assert.throws(
                    function () {
                        Duration.fromString(testInfo);
                    },
                    (err) =>
                        err instanceof TypeError &&
                        err.message ===
                            "Unable to convert '" +
                                expectedError +
                                "' to a duration",
                );
            });
        });
    });
    describe("fromString() with malformed standard format", function () {
        [
            "1h xyz 30m",
            "1h,30m",
            "1h30",
            "1hfoo",
            "1.5h",
            "abc",
            "",
            "-",
            "5",
            "10 days",
        ].forEach(function (input) {
            it(`throws for ${JSON.stringify(input)}`, function () {
                const source = input.startsWith("-")
                    ? input.substring(1)
                    : input;
                assert.throws(
                    () => Duration.fromString(input),
                    (err) =>
                        err instanceof TypeError &&
                        err.message ===
                            `Unable to convert '${source}' to a duration`,
                );
            });
        });
    });
    describe("#toString()", function () {
        it("should return the standard representation", function () {
            values.forEach(function (item) {
                if (!item[2] || item[2].indexOf("µs") >= 0) {
                    // not standard
                    return;
                }
                assert.strictEqual(item[0].toString(), item[2]);
            });
        });
    });
    describe("constructor type validation", function () {
        it("should create duration type correctly", function () {
            let keys = [0, Long.ZERO, 123, BigInt(0)];
            keys.forEach(function (item) {
                new Duration(0, 0, item);
            });
            new Duration(0, 0, 0);
        });
    });
    describe("constructor type validation (invalid types)", function () {
        it("should throw error when creating from invalid types", function () {
            let nsKeys = [
                "0",
                // eslint-disable-next-line no-loss-of-precision
                0xfffffffffffffffff,
                { _: 1 },
                [0],
                BigInt("213769213769213769213769"),
            ];
            nsKeys.forEach(function (item) {
                assert.throws(() => {
                    new Duration(0, 0, item);
                }, TypeError);
            });
            let daysKeys = ["0", Long.ZERO, BigInt(0), { _: 1 }, [0]];
            daysKeys.forEach(function (item) {
                assert.throws(() => {
                    new Duration(0, item, 0);
                }, TypeError);
            });
        });
    });
    describe("setter errors", function () {
        it("should validate if months setter throws an error", function () {
            assert.throws(
                function () {
                    let duration = new Duration(0, 0, 0);
                    duration.months = 1;
                },
                {
                    name: "SyntaxError",
                    message: "Duration months is read-only",
                },
            );
        });
        it("should validate if days setter throws an error", function () {
            assert.throws(
                function () {
                    let duration = new Duration(0, 0, 0);
                    duration.days = 1;
                },
                {
                    name: "SyntaxError",
                    message: "Duration days is read-only",
                },
            );
        });
        it("should validate if nanoseconds setter throws an error", function () {
            assert.throws(
                function () {
                    let duration = new Duration(0, 0, 0);
                    duration.nanoseconds = 1;
                },
                {
                    name: "SyntaxError",
                    message: "Duration nanoseconds is read-only",
                },
            );
        });
    });
});

/**
 * @param {Duration} actual
 * @param {Duration} expected
 * @param {String} input
 */
function assertDurationEqual(actual, expected, input) {
    assert.ok(
        actual.equals(expected),
        util.format("%j not equals to %j, from %s", actual, expected, input),
    );
}
