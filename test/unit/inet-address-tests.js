"use strict";
const assert = require("assert");
const helper = require("../test-helper");
const utils = require("../../lib/utils");
const InetAddress = require("../../lib/types").InetAddress;

describe("InetAddress", function () {
    describe("constructor", function () {
        it("should validate the Buffer length", function () {
            assert.throws(function () {
                return new InetAddress(utils.allocBufferUnsafe(10));
            }, Error);
            assert.throws(function () {
                return new InetAddress(null);
            }, Error);
            assert.throws(function () {
                return new InetAddress();
            }, Error);
            assert.doesNotThrow(function () {
                return new InetAddress(utils.allocBufferUnsafe(16));
            }, Error);
            assert.doesNotThrow(function () {
                return new InetAddress(utils.allocBufferUnsafe(4));
            }, Error);
        });
    });
    describe("#toString()", function () {
        it("should convert IPv6 to string representation", function () {
            let val = new InetAddress(
                utils.allocBufferFromString(
                    "aabb0000eeff00112233445566778899",
                    "hex",
                ),
            );
            assert.strictEqual(val.version, 6);
            assert.strictEqual(
                val.toString(),
                "aabb:0:eeff:11:2233:4455:6677:8899",
            );
            val = new InetAddress(
                utils.allocBufferFromString(
                    "aabbccddeeff00112233445566778899",
                    "hex",
                ),
            );
            assert.strictEqual(
                val.toString(),
                "aabb:ccdd:eeff:11:2233:4455:6677:8899",
            );
            val = new InetAddress(
                utils.allocBufferFromString(
                    "aabb0000000000112233445566778899",
                    "hex",
                ),
            );
            assert.strictEqual(val.toString(), "aabb::11:2233:4455:6677:8899");
            val = new InetAddress(
                utils.allocBufferFromString(
                    "aabb0001000100112233445500000000",
                    "hex",
                ),
            );
            assert.strictEqual(val.toString(), "aabb:1:1:11:2233:4455::");
            val = new InetAddress(
                utils.allocBufferFromString(
                    "00000000000100112233445500aa00bb",
                    "hex",
                ),
            );
            assert.strictEqual(val.toString(), "::1:11:2233:4455:aa:bb");
            val = new InetAddress(
                utils.allocBufferFromString(
                    "000000000000000022330000000000bb",
                    "hex",
                ),
            );
            assert.strictEqual(val.toString(), "::2233:0:0:bb");
            val = new InetAddress(
                utils.allocBufferFromString(
                    "00000000000000000000000000000001",
                    "hex",
                ),
            );
            assert.strictEqual(val.toString(), "::1");
        });
        it("should convert IPv4 to string representation", function () {
            let val = new InetAddress(
                utils.allocBufferFromArray([127, 0, 0, 1]),
            );
            assert.strictEqual(val.version, 4);
            assert.strictEqual(val.toString(), "127.0.0.1");
            val = new InetAddress(utils.allocBufferFromArray([198, 168, 1, 1]));
            assert.strictEqual(val.toString(), "198.168.1.1");
            val = new InetAddress(
                utils.allocBufferFromArray([10, 12, 254, 32]),
            );
            assert.strictEqual(val.toString(), "10.12.254.32");
        });
    });
    describe("#equals()", function () {
        it("should return true when the bytes are the same", function () {
            const hex1 = "aabb0000eeff00112233445566778899";
            const hex2 = "ffff0000eeff00112233445566778899";
            const buf1 = utils.allocBufferFromString(hex1, "hex");
            const val1 = new InetAddress(buf1);
            const val2 = new InetAddress(
                utils.allocBufferFromString(hex2, "hex"),
            );
            assert.ok(val1.equals(new InetAddress(buf1)));
            assert.ok(
                val1.equals(
                    new InetAddress(utils.allocBufferFromString(hex1, "hex")),
                ),
            );
            assert.ok(!val1.equals(val2));
        });
    });
    describe("fromString()", function () {
        it("should parse IPv6 string representation", function () {
            [
                "aabb:0:eeff:11:2233:4455:6677:8899",
                "aabb:1:eeff:11:2233:4455:6677:8899",
                "aabb:1:eeff:11:2233:4455:6677:8899",
                "::1:11:2233:4455:aa:bb",
                "::2233:0:0:bb",
                "::1234",
                "10fa::1",
                "3ffe:b00::1:0:0:a", // ensure furthest group is not truncated when preceding groups are longest segment of 0-bytes (NODEJS-255)
                "3ffe:0:0:1::a", // ensure furthest groups of 0-bytes are compressed when longest, but last non-0 bytes group is not truncated.
                "3ffe:0:0:1::", // ensure final groups of 0-bytes are compressed when longest and last group is also 0-bytes.
            ].forEach(function (item) {
                const val = InetAddress.fromString(item);
                helper.assertInstanceOf(val, InetAddress);
                assert.strictEqual(val.toString(), item);
            });
        });
        it("should parse IPv4 string representation", function () {
            let val = InetAddress.fromString("127.0.0.1");
            helper.assertInstanceOf(val, InetAddress);
            assert.strictEqual(val.toString(), "127.0.0.1");
            val = InetAddress.fromString("198.168.1.1");
            helper.assertInstanceOf(val, InetAddress);
            assert.strictEqual(val.toString(), "198.168.1.1");
            val = InetAddress.fromString("10.11.12.13");
            helper.assertInstanceOf(val, InetAddress);
            assert.strictEqual(val.toString(), "10.11.12.13");
        });
        it("should parse IPv4-Mapped IPv6 addresses", function () {
            [
                [
                    "0:0:0:0:0:FFFF:129.144.52.38",
                    "00000000000000000000ffff81903426",
                ],
                ["::ffff:129.144.52.38", "00000000000000000000ffff81903426"],
                ["::ffff:254.255.52.32", "00000000000000000000fffffeff3420"],
            ].forEach(function (item) {
                const ip = InetAddress.fromString(item[0]);
                assert.strictEqual(ip.toString("hex"), item[1]);
            });
        });
        it("should throw TypeError for invalid IPv6 address with embedded IPv4 address", function () {
            [
                ["0:0:0:0:0:0:129.144.52.38"],
                ["::13.1.68.3"],
                ["fe::13.1.68.3"],
            ].forEach(function (address) {
                assert.throws(function () {
                    InetAddress.fromString(address);
                }, TypeError);
            });
        });
        it("should throw TypeError when the string is not a valid address", function () {
            assert.throws(function () {
                InetAddress.fromString("127.0.0.1.10");
            }, TypeError);
            assert.throws(function () {
                InetAddress.fromString("127.0.");
            }, TypeError);
            assert.throws(function () {
                InetAddress.fromString(" 127.10.0.1");
            }, TypeError);
            assert.throws(function () {
                InetAddress.fromString("z");
            }, TypeError);
            assert.throws(function () {
                InetAddress.fromString("::Z:11:2233:4455:aa:bb");
            }, TypeError);
            assert.throws(function () {
                InetAddress.fromString(" ::a:11");
            }, TypeError);
            // The character pattern rejects a zone id.
            assert.throws(function () {
                InetAddress.fromString("fe80::1%eth0");
            }, TypeError);
        });
        it("should throw TypeError for malformed IPv6 strings", function () {
            [
                "1:2:3",
                "1:2:3:4",
                "1::2::3",
                "1:::2",
                "1:2:3:4:5:6:7:8::",
                ":1:2:3:4:5:6:7",
                "1:2:3:4:5:6:7:",
                "::ffff:1.2.3",
                "::ffff:256.1.1.1",
                "1:2:3:4:5:6:7:8:9",
                "12345::1",
                "1:2:3:4:5:6:7:1.2.3.4",
            ].forEach(function (address) {
                assert.throws(
                    function () {
                        InetAddress.fromString(address);
                    },
                    {
                        name: "TypeError",
                        message: /Value could not be parsed as InetAddress/,
                    },
                );
            });
        });
        it("should parse the boundary forms of IPv6 addresses", function () {
            [
                ["::", "00000000000000000000000000000000"],
                ["::1", "00000000000000000000000000000001"],
                ["1::", "00010000000000000000000000000000"],
                ["1:2:3:4:5:6:7:8", "00010002000300040005000600070008"],
                ["1:2:3:4:5:6:7::", "00010002000300040005000600070000"],
                ["::2:3:4:5:6:7:8", "00000002000300040005000600070008"],
                ["ABCD::EF", "abcd00000000000000000000000000ef"],
            ].forEach(function (item) {
                assert.strictEqual(
                    InetAddress.fromString(item[0]).toString("hex"),
                    item[1],
                );
            });
        });
        it("should throw TypeError for an empty value", function () {
            // An empty value is not an address.
            ["", null, undefined].forEach(function (value) {
                assert.throws(function () {
                    InetAddress.fromString(value);
                }, TypeError);
            });
        });
    });
    describe("setters", function () {
        it("should throw errors when trying to set a value", function () {
            const val = new InetAddress(
                utils.allocBufferFromArray([127, 0, 0, 1]),
            );
            assert.throws(
                function () {
                    val.buffer = utils.allocBufferFromArray([127, 0, 0, 1]);
                },
                {
                    name: "SyntaxError",
                    message: "InetAddress buffer is read-only",
                },
            );
            assert.throws(
                function () {
                    val.version = 6;
                },
                {
                    name: "SyntaxError",
                    message: "InetAddress version is read-only",
                },
            );
            assert.throws(
                function () {
                    val.length = 4;
                },
                {
                    name: "SyntaxError",
                    message: "InetAddress length is read-only",
                },
            );
        });
    });
    describe("#toString() zero-run compression", function () {
        const fromGroups = (groups) => {
            const buffer = Buffer.alloc(16);
            groups.forEach((g, i) => buffer.writeUInt16BE(g, i * 2));
            return new InetAddress(buffer);
        };
        // [groups, expected string]
        const cases = [
            // A shorter run must not leave a stale start for the next one.
            [[0, 0, 1, 0, 1, 1, 1, 1], "::1:0:1:1:1:1"],
            [[0x2001, 0, 0, 1, 0, 1, 1, 1], "2001::1:0:1:1:1"],
            // The longest run is at the end. The shorter run before it is kept.
            [[0, 1, 0, 1, 0, 0, 0, 0], "0:1:0:1::"],
            // Among equal runs, the first one is chosen.
            [[1, 0, 0, 1, 0, 0, 1, 1], "1::1:0:0:1:1"],
            // A single zero group is not shortened.
            [[1, 1, 1, 1, 1, 0, 1, 0], "1:1:1:1:1:0:1:0"],
        ];
        for (const [groups, expected] of cases) {
            it(`should print ${expected}`, function () {
                assert.strictEqual(fromGroups(groups).toString(), expected);
            });
        }

        // Reference: the WHATWG URL serializer follows rfc5952 4.2 for IPv6
        // hosts. It is compared on every zero / non-zero pattern of 8 groups.
        const urlReference = (groups) =>
            new URL(
                `http://[${groups.map((g) => g.toString(16)).join(":")}]/`,
            ).hostname.slice(1, -1);
        it("should match the rfc5952 form for every zero pattern", function () {
            for (const nonZero of [1, 0xabcd]) {
                for (let mask = 0; mask < 256; mask++) {
                    const groups = Array.from({ length: 8 }, (_, i) =>
                        (mask >> i) & 1 ? nonZero : 0,
                    );
                    const address = fromGroups(groups);
                    const text = address.toString();
                    assert.strictEqual(text, urlReference(groups));
                    assert.ok(
                        InetAddress.fromString(text)
                            .getBuffer()
                            .equals(address.getBuffer()),
                        text,
                    );
                }
            }
        });
        it("should read a single zero group written as ::", function () {
            // Older versions and cassandra-driver print this form.
            const address = InetAddress.fromString(
                "aabb::eeff:11:2233:4455:6677:8899",
            );
            assert.strictEqual(
                address.getBuffer().toString("hex"),
                "aabb0000eeff00112233445566778899",
            );
            assert.strictEqual(
                address.toString(),
                "aabb:0:eeff:11:2233:4455:6677:8899",
            );
        });
        it("should use the same string in toJSON()", function () {
            const address = fromGroups([0, 0, 1, 0, 1, 1, 1, 1]);
            assert.strictEqual(JSON.stringify(address), '"::1:0:1:1:1:1"');
        });
    });
});
