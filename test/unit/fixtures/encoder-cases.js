"use strict";

// Edge cases of the Encoder, for each type.
// test/unit/fixtures/encoder-bytes.json holds the bytes or the error that the Encoder
// gives for each case. Thus, the tests catch any change of an encoding.
// After you add a case, run `npm run build:ts`, and then
// `node scripts/generate-encoder-bytes.js --write`.
// A TODO comment marks a case whose result is a quirk of the Encoder.
// A fix of the quirk changes the frozen result of the case on purpose.

const Encoder = require("../../../lib/encoder");
const types = require("../../../lib/types");

const { dataTypes, Long, Uuid, TimeUuid } = types;
const t = (code, info) => ({ code, info });

const int = t(dataTypes.int);
const text = t(dataTypes.text);
const bigint = t(dataTypes.bigint);
const timestamp = t(dataTypes.timestamp);
const uuidString = "a3e4c8b2-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const udt = t(dataTypes.udt, {
    name: "u",
    fields: [
        { name: "a", type: int },
        { name: "b", type: text },
    ],
});
const tuple = t(dataTypes.tuple, [int, text]);
const Vector = require("../../../lib/types/vector");
const vector = (subtype, dimension) => ({
    code: dataTypes.custom,
    customTypeName: "vector",
    info: [subtype, dimension],
});
const vectorTypeName =
    "org.apache.cassandra.db.marshal.VectorType(org.apache.cassandra.db.marshal.FloatType, 2)";

/** The encoders that the cases use, by name. */
function makeEncoders() {
    return {
        default: new Encoder(4, {}),
        bigint: new Encoder(4, { encoding: { useBigIntAsLong: true } }),
        setMap: new Encoder(4, { encoding: { set: Set, map: Map } }),
        undefinedAsUnset: new Encoder(4, {
            encoding: { useUndefinedAsUnset: true },
        }),
        bigintVarint: new Encoder(4, { encoding: { useBigIntAsVarint: true } }),
    };
}

/**
 * Each case: [unique label, encoder name, type, value].
 * The value is a function, because some values are objects that a test could change.
 */
const cases = [
    // int
    ["int 0", "default", int, () => 0],
    ["int -1", "default", int, () => -1],
    ["int max", "default", int, () => 2147483647],
    ["int min", "default", int, () => -2147483648],
    // TODO: the fraction is dropped, so 1.9 becomes 1.
    // Reject a number that is not an integer.
    ["int fraction", "default", int, () => 1.9],
    ["int numeric string", "default", int, () => "12"],
    // TODO: true becomes 1, but float, double, varint and decimal reject
    // booleans. Reject booleans for all numeric types.
    ["int true", "default", int, () => true],
    // TODO: a RangeError with the message of Node. Throw a TypeError.
    ["int too large", "default", int, () => 2147483648],
    ["int NaN", "default", int, () => NaN],
    ["int bad string", "default", int, () => "x"],
    ["int object", "default", int, () => ({})],
    ["int null", "default", int, () => null],
    ["int unset", "default", int, () => types.unset],
    ["int undefined as unset", "undefinedAsUnset", int, () => undefined],

    // double
    ["double 1.5", "default", t(dataTypes.double), () => 1.5],
    ["double -0", "default", t(dataTypes.double), () => -0],
    ["double NaN", "default", t(dataTypes.double), () => NaN],
    ["double Infinity", "default", t(dataTypes.double), () => Infinity],
    ["double numeric string", "default", t(dataTypes.double), () => "2.5"],
    // TODO: the message shows NaN, not the input "abc". Show the input.
    ["double bad string", "default", t(dataTypes.double), () => "abc"],
    ["double boolean", "default", t(dataTypes.double), () => true],

    // boolean
    ["boolean true", "default", t(dataTypes.boolean), () => true],
    ["boolean false", "default", t(dataTypes.boolean), () => false],
    // TODO, for the next 4 cases: each truthy value is true, also the
    // string "false". Decide which values are valid, for example only
    // true and false.
    ["boolean 0", "default", t(dataTypes.boolean), () => 0],
    ["boolean string", "default", t(dataTypes.boolean), () => "x"],
    ["boolean empty string", "default", t(dataTypes.boolean), () => ""],
    ["boolean object", "default", t(dataTypes.boolean), () => ({})],

    // text, varchar, ascii
    ["text plain", "default", text, () => "plain"],
    ["text empty", "default", text, () => ""],
    ["text non-ASCII", "default", text, () => "zażółć 😀 \u0000"],
    // TODO: the lone surrogate becomes U+FFFD, with no error. Decide if a
    // string that is not well-formed UTF-16 is valid.
    ["text lone surrogate", "default", text, () => "a\ud800b"],
    ["text long", "default", text, () => "ł".repeat(3000)],
    ["text number", "default", text, () => 5],
    ["text object", "default", text, () => ({})],
    ["varchar plain", "default", t(dataTypes.varchar), () => "v"],
    ["ascii plain", "default", t(dataTypes.ascii), () => "abc"],
    // TODO: a character keeps only its low byte, so "ż" becomes "|".
    // Reject a character above U+007F.
    ["ascii non-ASCII", "default", t(dataTypes.ascii), () => "zaż"],
    ["ascii long", "default", t(dataTypes.ascii), () => "a".repeat(3000)],
    // TODO: the message names text, not ascii.
    ["ascii number", "default", t(dataTypes.ascii), () => 5],

    // blob
    ["blob Buffer", "default", t(dataTypes.blob), () => Buffer.from([1, 2, 3])],
    ["blob empty Buffer", "default", t(dataTypes.blob), () => Buffer.alloc(0)],
    // TODO: accept a Uint8Array.
    [
        "blob Uint8Array",
        "default",
        t(dataTypes.blob),
        () => new Uint8Array([1, 2]),
    ],
    ["blob string", "default", t(dataTypes.blob), () => "abc"],
    ["blob number", "default", t(dataTypes.blob), () => 5],
    ["blob array", "default", t(dataTypes.blob), () => [1, 2]],
    [
        "list of blobs",
        "default",
        t(dataTypes.list, t(dataTypes.blob)),
        () => [Buffer.from([1]), Buffer.alloc(0)],
    ],
    [
        "list with a bad blob",
        "default",
        t(dataTypes.list, t(dataTypes.blob)),
        () => ["abc"],
    ],

    // a type code without an encoding
    // TODO: an Error, but "custom unknown" gives a TypeError. Use one
    // error class.
    ["unknown type code", "default", t(999), () => 1],

    // bigint and counter, with Long
    ["bigint Long 0", "default", bigint, () => Long.ZERO],
    ["bigint Long -1", "default", bigint, () => Long.NEG_ONE],
    ["bigint Long max", "default", bigint, () => Long.MAX_VALUE],
    ["bigint Long min", "default", bigint, () => Long.MIN_VALUE],
    // The ends of the 64-bit range, as a number and as a string.
    ["bigint Long number -2^63", "default", bigint, () => -(2 ** 63)],
    ["bigint Long number 2^63 - 1024", "default", bigint, () => 2 ** 63 - 1024],
    ["bigint Long string max", "default", bigint, () => "9223372036854775807"],
    ["bigint Long string min", "default", bigint, () => "-9223372036854775808"],
    [
        "counter Long number -2^63",
        "default",
        t(dataTypes.counter),
        () => -(2 ** 63),
    ],
    [
        "bigint Long unsigned max signed",
        "default",
        bigint,
        () => Long.fromString("9223372036854775807", true),
    ],
    [
        "bigint Long unsigned 5",
        "default",
        bigint,
        () => Long.fromNumber(5, true),
    ],
    ["bigint Long number", "default", bigint, () => 7],
    ["bigint Long negative number", "default", bigint, () => -7],
    ["bigint Long string", "default", bigint, () => "123"],
    // TODO: a string that is not a number becomes 0. Reject it.
    ["bigint Long bad string", "default", bigint, () => "abc"],
    // TODO: only the digits before "e" count, so "1e3" becomes 1. Use one
    // parser for the numeric strings of all types.
    ["bigint Long exponent string", "default", bigint, () => "1e3"],
    // TODO: an Error with the message "empty string". Throw a TypeError.
    ["bigint Long empty string", "default", bigint, () => ""],
    // TODO: Long mode rejects a BigInt. Accept a BigInt in all modes.
    ["bigint Long BigInt", "default", bigint, () => 5n],
    ["bigint Long object", "default", bigint, () => ({})],
    ["counter Long", "default", t(dataTypes.counter), () => Long.fromNumber(5)],
    // TODO: a number or a decimal string out of the 64-bit range saturates or
    // wraps, and NaN gives 0. Reject them.
    ["bigint Long number 2^63", "default", bigint, () => 2 ** 63],
    ["bigint Long number 2^64", "default", bigint, () => 2 ** 64],
    [
        "bigint Long number below min",
        "default",
        bigint,
        () => -(2 ** 63) - 2048,
    ],
    ["bigint Long number NaN", "default", bigint, () => NaN],
    [
        "bigint Long unsigned 2^63",
        "default",
        bigint,
        () => Long.fromString("9223372036854775808", true),
    ],
    [
        "bigint Long unsigned max",
        "default",
        bigint,
        () => Long.MAX_UNSIGNED_VALUE,
    ],
    [
        "timestamp Long unsigned 2^63",
        "default",
        timestamp,
        () => Long.fromString("9223372036854775808", true),
    ],
    ["bigint Long number Infinity", "default", bigint, () => Infinity],
    ["bigint Long number -Infinity", "default", bigint, () => -Infinity],
    [
        "bigint Long string too large",
        "default",
        bigint,
        () => "9223372036854775808",
    ],
    [
        "bigint Long string below min",
        "default",
        bigint,
        () => "-9223372036854775809",
    ],
    [
        "counter Long number 2^64",
        "default",
        t(dataTypes.counter),
        () => 2 ** 64,
    ],
    ["counter Long number NaN", "default", t(dataTypes.counter), () => NaN],
    [
        "counter Long number 2^63",
        "default",
        t(dataTypes.counter),
        () => 2 ** 63,
    ],
    [
        "counter Long number below min",
        "default",
        t(dataTypes.counter),
        () => -(2 ** 63) - 2048,
    ],

    // bigint and counter, with BigInt
    ["bigint BigInt 0", "bigint", bigint, () => 0n],
    ["bigint BigInt -1", "bigint", bigint, () => -1n],
    ["bigint BigInt max", "bigint", bigint, () => 2n ** 63n - 1n],
    ["bigint BigInt min", "bigint", bigint, () => -(2n ** 63n)],
    [
        "counter BigInt max",
        "bigint",
        t(dataTypes.counter),
        () => 2n ** 63n - 1n,
    ],
    ["counter BigInt min", "bigint", t(dataTypes.counter), () => -(2n ** 63n)],
    // TODO: the value keeps only its low 64 bits, so 2^64 + 5 becomes 5.
    // Reject a value out of range.
    ["bigint BigInt too large", "bigint", bigint, () => 2n ** 64n + 5n],
    ["bigint BigInt string", "bigint", bigint, () => "7"],
    // TODO: a SyntaxError. Throw a TypeError.
    ["bigint BigInt bad string", "bigint", bigint, () => "abc"],
    // TODO: BigInt mode rejects a number, also 5. Accept a safe integer in
    // all modes.
    ["bigint BigInt number", "bigint", bigint, () => 5],
    // TODO: BigInt mode rejects a Long. Decide if it accepts one.
    ["bigint BigInt Long", "bigint", bigint, () => Long.ONE],
    ["counter BigInt", "bigint", t(dataTypes.counter), () => 5n],
    // TODO: a BigInt below the minimum keeps its low 64 bits. Reject it.
    ["bigint BigInt 2^63", "bigint", bigint, () => 2n ** 63n],
    ["bigint BigInt below min", "bigint", bigint, () => -(2n ** 63n) - 1n],
    ["counter BigInt 2^63", "bigint", t(dataTypes.counter), () => 2n ** 63n],
    [
        "counter BigInt below min",
        "bigint",
        t(dataTypes.counter),
        () => -(2n ** 63n) - 1n,
    ],
    [
        "counter BigInt too large",
        "bigint",
        t(dataTypes.counter),
        () => 2n ** 64n + 5n,
    ],
    [
        "timestamp BigInt mode too large",
        "bigint",
        timestamp,
        () => 2n ** 64n + 5n,
    ],

    // timestamp
    ["timestamp epoch", "default", timestamp, () => new Date(0)],
    ["timestamp -1", "default", timestamp, () => new Date(-1)],
    ["timestamp recent", "default", timestamp, () => new Date(1700000000123)],
    ["timestamp max", "default", timestamp, () => new Date(8.64e15)],
    ["timestamp min", "default", timestamp, () => new Date(-8.64e15)],
    ["timestamp number -2^63", "default", timestamp, () => -(2 ** 63)],
    ["timestamp BigInt mode max", "bigint", timestamp, () => 2n ** 63n - 1n],
    ["timestamp BigInt mode min", "bigint", timestamp, () => -(2n ** 63n)],
    ["timestamp number", "default", timestamp, () => 1234],
    // TODO: a number out of the 64-bit range saturates, and NaN gives 0. Reject them.
    ["timestamp number 2^64", "default", timestamp, () => 2 ** 64],
    ["timestamp number NaN", "default", timestamp, () => NaN],
    ["timestamp number Infinity", "default", timestamp, () => Infinity],
    ["timestamp number 2^63", "default", timestamp, () => 2 ** 63],
    [
        "timestamp number below min",
        "default",
        timestamp,
        () => -(2 ** 63) - 2048,
    ],
    ["timestamp BigInt mode 2^63", "bigint", timestamp, () => 2n ** 63n],
    [
        "timestamp BigInt mode below min",
        "bigint",
        timestamp,
        () => -(2n ** 63n) - 1n,
    ],
    ["timestamp string", "default", timestamp, () => "2020-01-01T00:00:00Z"],
    ["timestamp Long", "default", timestamp, () => Long.fromNumber(99)],
    ["timestamp invalid Date", "default", timestamp, () => new Date(NaN)],
    ["timestamp bad string", "default", timestamp, () => "not a date"],
    // TODO: the message names bigint, not timestamp.
    ["timestamp object", "default", timestamp, () => ({})],
    ["timestamp BigInt mode Date", "bigint", timestamp, () => new Date(-5)],
    ["timestamp BigInt mode number", "bigint", timestamp, () => 123],
    ["timestamp BigInt mode BigInt", "bigint", timestamp, () => 77n],
    // TODO: a RangeError with the message of Node. Throw a TypeError.
    ["timestamp BigInt mode fraction", "bigint", timestamp, () => 1.5],

    // uuid and timeuuid
    [
        "uuid Uuid",
        "default",
        t(dataTypes.uuid),
        () => Uuid.fromString(uuidString),
    ],
    ["uuid string", "default", t(dataTypes.uuid), () => uuidString],
    ["uuid bad string", "default", t(dataTypes.uuid), () => "not a uuid"],
    ["uuid number", "default", t(dataTypes.uuid), () => 5],
    [
        "timeuuid TimeUuid",
        "default",
        t(dataTypes.timeuuid),
        () => TimeUuid.fromDate(new Date(0), 0, "abcdef", "ab"),
    ],
    // TODO: this UUID has version 4, not 1. Check the version.
    ["timeuuid string", "default", t(dataTypes.timeuuid), () => uuidString],

    // float, smallint, tinyint and inet
    ["float 1.5", "default", t(dataTypes.float), () => 1.5],
    ["float rounded", "default", t(dataTypes.float), () => 0.1],
    ["float NaN", "default", t(dataTypes.float), () => NaN],
    ["float numeric string", "default", t(dataTypes.float), () => "2.5"],
    // TODO: the message shows NaN, not the input "abc". Show the input.
    ["float bad string", "default", t(dataTypes.float), () => "abc"],
    ["float boolean", "default", t(dataTypes.float), () => true],
    ["smallint -1", "default", t(dataTypes.smallint), () => -1],
    ["smallint numeric string", "default", t(dataTypes.smallint), () => "12"],
    // TODO: a RangeError with the message of Node. Throw a TypeError.
    ["smallint too large", "default", t(dataTypes.smallint), () => 40000],
    ["smallint NaN", "default", t(dataTypes.smallint), () => NaN],
    ["tinyint -1", "default", t(dataTypes.tinyint), () => -1],
    // TODO: the fraction is dropped, so 1.9 becomes 1.
    // Reject a number that is not an integer.
    ["tinyint fraction", "default", t(dataTypes.tinyint), () => 1.9],
    // TODO: a RangeError with the message of Node. Throw a TypeError.
    ["tinyint too large", "default", t(dataTypes.tinyint), () => 200],
    ["tinyint bad string", "default", t(dataTypes.tinyint), () => "x"],
    [
        "inet IPv4",
        "default",
        t(dataTypes.inet),
        () => types.InetAddress.fromString("10.0.0.1"),
    ],
    [
        "inet IPv6",
        "default",
        t(dataTypes.inet),
        () => types.InetAddress.fromString("::1"),
    ],
    ["inet string", "default", t(dataTypes.inet), () => "192.168.1.2"],
    ["inet bad string", "default", t(dataTypes.inet), () => "not an address"],
    ["inet number", "default", t(dataTypes.inet), () => 5],

    // list and set
    ["list int", "default", t(dataTypes.list, int), () => [1, 2]],
    ["list empty", "default", t(dataTypes.list, int), () => []],
    ["list text", "default", t(dataTypes.list, text), () => ["a", "bb"]],
    ["list mixed", "default", t(dataTypes.list, int), () => [1, "2"]],
    [
        "list of lists",
        "default",
        t(dataTypes.list, t(dataTypes.list, int)),
        () => [[1], [2, 3]],
    ],
    ["list null item", "default", t(dataTypes.list, int), () => [1, null]],
    [
        "list undefined item",
        "default",
        t(dataTypes.list, int),
        () => [1, undefined],
    ],
    ["list unset item", "default", t(dataTypes.list, int), () => [types.unset]],
    [
        "list Buffer item",
        "default",
        t(dataTypes.list, t(dataTypes.boolean)),
        () => [Buffer.from([0])],
    ],
    ["list bad item", "default", t(dataTypes.list, int), () => ["x"]],
    ["list not array", "default", t(dataTypes.list, int), () => "abc"],
    ["set int", "default", t(dataTypes.set, int), () => [3, 4]],
    ["set empty", "default", t(dataTypes.set, int), () => []],
    // TODO: a JS Set needs the set option, and the message names list.
    // Accept a JS Set.
    ["set Set object", "default", t(dataTypes.set, int), () => new Set([1])],

    // map
    [
        "map text int",
        "default",
        t(dataTypes.map, [text, int]),
        () => ({ a: 1, b: 2 }),
    ],
    ["map empty", "default", t(dataTypes.map, [text, int]), () => ({})],
    // TODO, for the next 2 cases: a JS Map without the map option becomes
    // an empty map. Encode the entries of the Map.
    [
        "map Map object",
        "default",
        t(dataTypes.map, [text, int]),
        () => new Map([["a", 1]]),
    ],
    [
        "map int keys",
        "default",
        t(dataTypes.map, [int, text]),
        () => new Map([[1, "x"]]),
    ],
    [
        "map nested",
        "default",
        t(dataTypes.map, [text, t(dataTypes.list, text)]),
        () => ({ k: ["x"] }),
    ],
    [
        "map null value",
        "default",
        t(dataTypes.map, [text, int]),
        () => ({ a: null }),
    ],
    [
        "map unset value",
        "default",
        t(dataTypes.map, [text, int]),
        () => ({ a: types.unset }),
    ],
    [
        "map undefined value",
        "default",
        t(dataTypes.map, [text, int]),
        () => ({ a: undefined }),
    ],
    [
        "map Buffer value",
        "default",
        t(dataTypes.map, [text, t(dataTypes.boolean)]),
        () => ({ a: Buffer.from([0]) }),
    ],
    [
        "map bad value",
        "default",
        t(dataTypes.map, [text, int]),
        () => ({ a: "x" }),
    ],
    [
        "map inherited key",
        "default",
        t(dataTypes.map, [text, int]),
        () => Object.assign(Object.create({ inherited: 1 }), { own: 2 }),
    ],
    [
        "map null prototype",
        "default",
        t(dataTypes.map, [text, int]),
        () => Object.assign(Object.create(null), { a: 1 }),
    ],

    // More collection edge cases
    // TODO: each item gets its own guessed type, so this list holds a
    // double and a text. Guess the type once, or reject items of
    // different types.
    ["list no subtype", "default", t(dataTypes.list), () => [1, "x"]],
    ["list sparse", "default", t(dataTypes.list, int), () => [1, , 3]], // eslint-disable-line no-sparse-arrays
    [
        "list of empty list",
        "default",
        t(dataTypes.list, t(dataTypes.list, int)),
        () => [[]],
    ],
    [
        "set of empty set",
        "default",
        t(dataTypes.set, t(dataTypes.set, int)),
        () => [[]],
    ],
    ["list no subtype of empty list", "default", t(dataTypes.list), () => [[]]],
    [
        "set Set object with option",
        "setMap",
        t(dataTypes.set, int),
        () => new Set([5, 6]),
    ],
    [
        "set Set object null item",
        "setMap",
        t(dataTypes.set, int),
        () => new Set([null]),
    ],
    // TODO: each key and value gets its own guessed type. See "list no
    // subtype".
    ["map no subtypes", "default", t(dataTypes.map), () => ({ a: 1 })],
    [
        "map value empty list",
        "default",
        t(dataTypes.map, [text, t(dataTypes.list, int)]),
        () => ({ a: [] }),
    ],
    [
        "map key empty list",
        "setMap",
        t(dataTypes.map, [t(dataTypes.list, int), int]),
        () => new Map([[[], 1]]),
    ],
    [
        "map Map object with option",
        "setMap",
        t(dataTypes.map, [text, int]),
        () => new Map([["k", 5]]),
    ],
    [
        "map Map object null key",
        "setMap",
        t(dataTypes.map, [text, int]),
        () => new Map([[null, 5]]),
    ],
    [
        "map Map object unset value",
        "setMap",
        t(dataTypes.map, [text, int]),
        () => new Map([["k", types.unset]]),
    ],

    // udt
    ["udt fields", "default", udt, () => ({ a: 1, b: "x" })],
    ["udt missing field", "default", udt, () => ({ a: 1 })],
    // TODO: the field c is not in the type, and it is ignored. Reject it.
    ["udt extra field", "default", udt, () => ({ a: 1, b: "x", c: 2 })],
    ["udt null field", "default", udt, () => ({ a: null, b: "x" })],
    ["udt unset field", "default", udt, () => ({ a: types.unset, b: "x" })],
    [
        "udt undefined field as unset",
        "undefinedAsUnset",
        udt,
        () => ({ a: undefined, b: "x" }),
    ],
    [
        "udt Buffer field",
        "default",
        udt,
        () => ({ a: Buffer.from([0, 0, 0, 7]), b: Buffer.alloc(0) }),
    ],
    [
        "udt empty list field",
        "default",
        t(dataTypes.udt, {
            name: "u",
            fields: [{ name: "l", type: t(dataTypes.list, int) }],
        }),
        () => ({ l: [] }),
    ],
    [
        "udt nested",
        "default",
        t(dataTypes.udt, { name: "o", fields: [{ name: "in", type: udt }] }),
        () => ({ in: { a: 2, b: "y" } }),
    ],
    ["udt bad field", "default", udt, () => ({ a: "x", b: "y" })],
    ["udt not an object", "default", udt, () => 5],
    ["udt JSON string", "default", udt, () => '{"a":1}'],
    ["udt array", "default", udt, () => [1, "x"]],
    ["udt Map", "default", udt, () => new Map([["a", 1]])],
    [
        "udt class instance",
        "default",
        udt,
        () =>
            new (class {
                constructor() {
                    this.a = 1;
                    this.b = "x";
                }
            })(),
    ],

    // tuple
    ["tuple values", "default", tuple, () => new types.Tuple(1, "x")],
    // TODO: only 1 item is written. Scylla accepts these bytes and reads
    // the missing item as null. The decoder of the driver gives undefined
    // for it. The spec allows fewer values only for a UDT. Write null for
    // each missing item.
    ["tuple shorter value", "default", tuple, () => new types.Tuple(1)],
    // TODO: the extra item is dropped. Reject the value.
    ["tuple longer value", "default", tuple, () => new types.Tuple(1, "x", 3)],
    ["tuple null item", "default", tuple, () => new types.Tuple(null, "x")],
    [
        "tuple unset item",
        "default",
        tuple,
        () => new types.Tuple(types.unset, "x"),
    ],
    ["tuple bad item", "default", tuple, () => new types.Tuple("x", "y")],
    [
        "tuple in list",
        "default",
        t(dataTypes.list, tuple),
        () => [new types.Tuple(1, "a")],
    ],
    ["tuple from array", "default", tuple, () => [1, "x"]],
    ["tuple from number", "default", tuple, () => 5],
    [
        "tuple-like object",
        "default",
        tuple,
        () => ({ get: (i) => [1, "x"][i], length: 2 }),
    ],
    [
        "tuple without item types",
        "default",
        t(dataTypes.tuple),
        () => new types.Tuple(1),
    ],
    ["udt without fields", "default", t(dataTypes.udt), () => ({ a: 1 })],
    [
        "udt field without type",
        "default",
        t(dataTypes.udt, { name: "u", fields: [{ name: "a" }] }),
        () => ({ a: 1 }),
    ],
    [
        "udt field hole",
        "default",
        t(dataTypes.udt, { name: "u", fields: [, { name: "b", type: int }] }), // eslint-disable-line no-sparse-arrays
        () => ({ b: 1 }),
    ],
    [
        "udt field null",
        "default",
        t(dataTypes.udt, { name: "u", fields: [null] }),
        () => ({ a: 1 }),
    ],
    [
        "tuple sparse item types",
        "default",
        t(dataTypes.tuple, new Array(1)),
        () => new types.Tuple(1),
    ],
    [
        "udt field type by name",
        "default",
        t(dataTypes.udt, { name: "u", fields: [{ name: "a", type: "int" }] }),
        () => ({ a: 1 }),
    ],
    [
        "tuple with no item types",
        "default",
        t(dataTypes.tuple, []),
        () => new types.Tuple(1),
    ],
    [
        "tuple item without type",
        "default",
        t(dataTypes.tuple, [int, undefined]),
        () => new types.Tuple(1, 2),
    ],

    // custom: vector and duration
    [
        "vector float",
        "default",
        vector(t(dataTypes.float), 2),
        () => new Vector(new Float32Array([1.5, -2])),
    ],
    [
        "vector double",
        "default",
        vector(t(dataTypes.double), 2),
        () => new Vector([1.5, -2], "double"),
    ],
    [
        "vector int",
        "default",
        vector(int, 3),
        () => new Vector([1, -2, 3], "int"),
    ],
    [
        "vector bigint",
        "default",
        vector(bigint, 1),
        () => new Vector([Long.ONE], "bigint"),
    ],
    [
        "vector text",
        "default",
        vector(text, 2),
        () => new Vector(["a", "bb"], "text"),
    ],
    [
        "vector of lists",
        "default",
        vector(t(dataTypes.list, int), 2),
        () => new Vector([[1], [2, 3]]),
    ],
    [
        "vector type name",
        "default",
        t(dataTypes.custom, vectorTypeName),
        () => new Vector(new Float32Array([1, 2])),
    ],
    [
        "vector Buffer item",
        "default",
        vector(int, 1),
        () => new Vector([Buffer.from([0, 0, 0, 9])], "int"),
    ],
    [
        "vector null item",
        "default",
        vector(int, 2),
        () => new Vector([1, null], "int"),
    ],
    [
        "vector null item variable",
        "default",
        vector(text, 2),
        () => new Vector(["a", null], "text"),
    ],
    [
        "vector bad item",
        "default",
        vector(int, 1),
        () => new Vector(["x"], "int"),
    ],
    [
        "vector wrong dimension",
        "default",
        vector(int, 3),
        () => new Vector([1, 2], "int"),
    ],
    // TODO: an array is rejected, but a list accepts one. Accept an array.
    ["vector not a Vector", "default", vector(int, 2), () => [1, 2]],
    [
        "vector empty list element",
        "default",
        vector(t(dataTypes.list, int), 2),
        () => new Vector([[1], []]),
    ],
    [
        "vector element type by name",
        "default",
        vector("int", 2),
        () => new Vector([1, 2], "int"),
    ],
    [
        "vector element type by code",
        "default",
        vector(dataTypes.int, 2),
        () => new Vector([1, 2], "int"),
    ],
    [
        "vector unknown element type name",
        "default",
        vector("no_such_type", 1),
        () => new Vector([1], "int"),
    ],
    [
        "vector without element type",
        "default",
        vector(undefined, 1),
        () => new Vector([1], "int"),
    ],
    [
        "vector dimension as string",
        "default",
        vector(int, "1"),
        () => new Vector([1], "int"),
    ],
    [
        "vector dimension 0",
        "default",
        vector(int, 0),
        () => new Vector([1], "int"),
    ],
    [
        "vector without type information",
        "default",
        { code: dataTypes.custom, customTypeName: "vector" },
        () => new Vector([1], "int"),
    ],
    [
        "custom duration",
        "default",
        t(dataTypes.custom, "org.apache.cassandra.db.marshal.DurationType"),
        () => new types.Duration(1, 2, Long.fromNumber(3)),
    ],
    ["custom unknown", "default", t(dataTypes.custom, "no.such.Type"), () => 1],

    // date and time
    [
        "date LocalDate",
        "default",
        t(dataTypes.date),
        () => new types.LocalDate(2020, 1, 15),
    ],
    ["date epoch", "default", t(dataTypes.date), () => new types.LocalDate(0)],
    [
        "date before epoch",
        "default",
        t(dataTypes.date),
        () => new types.LocalDate(-1),
    ],
    // Days out of the range of Date: LocalDate keeps the number of days.
    [
        "date max days",
        "default",
        t(dataTypes.date),
        () => new types.LocalDate(2147483647),
    ],
    [
        "date min days",
        "default",
        t(dataTypes.date),
        () => new types.LocalDate(-2147483648),
    ],
    ["date string", "default", t(dataTypes.date), () => "2020-01-15"],
    [
        "date negative year string",
        "default",
        t(dataTypes.date),
        () => "-0001-03-04",
    ],
    // TODO: a string of digits is a number of days, so "2020" is
    // 1975-07-14. In CQL, an integer date is unsigned, with the epoch at
    // 2^31. Decide if such strings are valid.
    ["date days string", "default", t(dataTypes.date), () => "-5"],
    // A Date at local midnight, because LocalDate.fromDate uses the local time zone.
    // TODO: the date depends on the time zone of the process. Decide
    // between UTC and local time. With UTC, this case must use midnight UTC.
    ["date Date", "default", t(dataTypes.date), () => new Date(2020, 0, 15)],
    // TODO, for the next 3 cases: the message holds the text of another
    // error. Use one format for the messages.
    ["date invalid Date", "default", t(dataTypes.date), () => new Date(NaN)],
    ["date bad month", "default", t(dataTypes.date), () => "2020-13-01"],
    ["date bad string", "default", t(dataTypes.date), () => "not a date"],
    ["date number", "default", t(dataTypes.date), () => 5],
    [
        "time zero",
        "default",
        t(dataTypes.time),
        () => new types.LocalTime(Long.ZERO),
    ],
    [
        "time max",
        "default",
        t(dataTypes.time),
        () => new types.LocalTime(Long.fromString("86399999999999")),
    ],
    [
        "time LocalTime",
        "default",
        t(dataTypes.time),
        () => types.LocalTime.fromString("13:45:30.123456789"),
    ],
    ["time string", "default", t(dataTypes.time), () => "13:45:30.123456789"],
    [
        "time string without seconds",
        "default",
        t(dataTypes.time),
        () => "01:02",
    ],
    // TODO, for the next 2 cases: the message holds the text of another
    // error. Use one format for the messages.
    ["time bad hour", "default", t(dataTypes.time), () => "25:00"],
    [
        "time below nanoseconds",
        "default",
        t(dataTypes.time),
        () => "00:00:00.1234567890",
    ],
    // TODO, for the next 3 cases: time rejects a number, a Date and a Long.
    // Decide which of them to accept.
    ["time number", "default", t(dataTypes.time), () => 5],
    ["time Date", "default", t(dataTypes.time), () => new Date(0)],
    ["time Long", "default", t(dataTypes.time), () => Long.fromNumber(5)],

    // varint and decimal
    ["varint 0", "default", t(dataTypes.varint), () => 0],
    ["varint -1", "default", t(dataTypes.varint), () => -1],
    ["varint 127", "default", t(dataTypes.varint), () => 127],
    ["varint 128", "default", t(dataTypes.varint), () => 128],
    ["varint -128", "default", t(dataTypes.varint), () => -128],
    ["varint -129", "default", t(dataTypes.varint), () => -129],
    ["varint 255", "default", t(dataTypes.varint), () => 255],
    ["varint 256", "default", t(dataTypes.varint), () => 256],
    ["varint 2^31", "default", t(dataTypes.varint), () => 2147483648],
    ["varint 2^32 - 1", "default", t(dataTypes.varint), () => 4294967295],
    ["varint 2^32", "default", t(dataTypes.varint), () => 4294967296],
    ["varint -(2^32)", "default", t(dataTypes.varint), () => -4294967296],
    ["varint -(2^32) - 1", "default", t(dataTypes.varint), () => -4294967297],
    [
        "varint max safe integer",
        "default",
        t(dataTypes.varint),
        () => Number.MAX_SAFE_INTEGER,
    ],
    // TODO: the fraction is dropped, so 1.5 becomes 1.
    // Reject a number that is not an integer.
    ["varint fraction", "default", t(dataTypes.varint), () => 1.5],
    // TODO: NaN becomes 0. Reject it.
    ["varint NaN", "default", t(dataTypes.varint), () => NaN],
    [
        "varint Integer",
        "default",
        t(dataTypes.varint),
        () => types.Integer.fromString("123456789012345678901234567890"),
    ],
    [
        "varint negative Integer",
        "default",
        t(dataTypes.varint),
        () => types.Integer.fromString("-123456789012345678901234567890"),
    ],
    [
        "varint Integer from bits",
        "default",
        t(dataTypes.varint),
        () => types.Integer.fromBits([0, -1, 0x7f]),
    ],
    [
        "varint numeric string",
        "default",
        t(dataTypes.varint),
        () => "-12345678901234567890",
    ],
    ["varint empty string", "default", t(dataTypes.varint), () => ""],
    // TODO: a string that is not a number becomes 0. Reject it.
    ["varint bad string", "default", t(dataTypes.varint), () => "abc"],
    [
        "varint Buffer",
        "default",
        t(dataTypes.varint),
        () => Buffer.from([1, 2]),
    ],
    ["varint boolean", "default", t(dataTypes.varint), () => true],
    // TODO: Integer mode rejects a BigInt. Accept a BigInt in all modes.
    ["varint BigInt", "default", t(dataTypes.varint), () => 5n],
    ["varint BigInt mode 0", "bigintVarint", t(dataTypes.varint), () => 0n],
    ["varint BigInt mode -1", "bigintVarint", t(dataTypes.varint), () => -1n],
    ["varint BigInt mode 127", "bigintVarint", t(dataTypes.varint), () => 127n],
    ["varint BigInt mode 128", "bigintVarint", t(dataTypes.varint), () => 128n],
    [
        "varint BigInt mode -128",
        "bigintVarint",
        t(dataTypes.varint),
        () => -128n,
    ],
    [
        "varint BigInt mode -129",
        "bigintVarint",
        t(dataTypes.varint),
        () => -129n,
    ],
    ["varint BigInt mode 255", "bigintVarint", t(dataTypes.varint), () => 255n],
    ["varint BigInt mode 256", "bigintVarint", t(dataTypes.varint), () => 256n],
    [
        "varint BigInt mode -256",
        "bigintVarint",
        t(dataTypes.varint),
        () => -256n,
    ],
    [
        "varint BigInt mode 2^64",
        "bigintVarint",
        t(dataTypes.varint),
        () => 2n ** 64n,
    ],
    [
        "varint BigInt mode -(2^64)",
        "bigintVarint",
        t(dataTypes.varint),
        () => -(2n ** 64n),
    ],
    [
        "varint BigInt mode 2^64 - 1",
        "bigintVarint",
        t(dataTypes.varint),
        () => 2n ** 64n - 1n,
    ],
    [
        "varint BigInt mode large",
        "bigintVarint",
        t(dataTypes.varint),
        () => 123456789012345678901234567890n,
    ],
    [
        "varint BigInt mode negative large",
        "bigintVarint",
        t(dataTypes.varint),
        () => -123456789012345678901234567890n,
    ],
    [
        "varint BigInt mode numeric string",
        "bigintVarint",
        t(dataTypes.varint),
        () => "-123",
    ],
    // TODO: a SyntaxError. Throw a TypeError.
    [
        "varint BigInt mode bad string",
        "bigintVarint",
        t(dataTypes.varint),
        () => "abc",
    ],
    // TODO: BigInt mode rejects a number, also 5. Accept a safe integer in
    // all modes.
    ["varint BigInt mode number", "bigintVarint", t(dataTypes.varint), () => 5],
    // TODO: BigInt mode rejects an Integer. Decide if it accepts one.
    [
        "varint BigInt mode Integer",
        "bigintVarint",
        t(dataTypes.varint),
        () => types.Integer.fromNumber(5),
    ],
    [
        "decimal BigDecimal",
        "default",
        t(dataTypes.decimal),
        () => types.BigDecimal.fromString("12345.6789"),
    ],
    ["decimal negative", "default", t(dataTypes.decimal), () => "-0.001"],
    ["decimal zero", "default", t(dataTypes.decimal), () => 0],
    ["decimal number fraction", "default", t(dataTypes.decimal), () => 1.25],
    // TODO: the scale is 20, because the number goes through toFixed(20).
    // The value is correct. A fix of "decimal number 1e21" can change the
    // scale to 7.
    [
        "decimal number with exponent",
        "default",
        t(dataTypes.decimal),
        () => 1e-7,
    ],
    // TODO: 1e21 becomes 1, because toFixed gives exponent notation for
    // 1e21 and more. Read the exponent.
    ["decimal number 1e21", "default", t(dataTypes.decimal), () => 1e21],
    // TODO: NaN becomes 0. Reject it.
    ["decimal NaN", "default", t(dataTypes.decimal), () => NaN],
    [
        "decimal large",
        "default",
        t(dataTypes.decimal),
        () => "123456789012345678901234567890.123",
    ],
    [
        "decimal negative large",
        "default",
        t(dataTypes.decimal),
        () => "-98765432109876543210.5",
    ],
    [
        "decimal negative scale",
        "default",
        t(dataTypes.decimal),
        () => new types.BigDecimal(types.Integer.fromNumber(5), -3),
    ],
    // TODO: the spaces are ignored. Decide if they are valid, with one
    // parser for the numeric strings of all types.
    [
        "decimal string with spaces",
        "default",
        t(dataTypes.decimal),
        () => " 1.5 ",
    ],
    // TODO: the message is about null or undefined, not the empty string.
    ["decimal empty string", "default", t(dataTypes.decimal), () => ""],
    // TODO: a string that is not a number becomes 0. Reject it.
    ["decimal bad string", "default", t(dataTypes.decimal), () => "abc"],
    // TODO: the message names varint, not decimal.
    ["decimal boolean", "default", t(dataTypes.decimal), () => true],
    // TODO: decimal rejects a BigInt, and the message names varint. Accept
    // a BigInt.
    ["decimal BigInt", "default", t(dataTypes.decimal), () => 5n],

    // duration
    [
        "duration zero",
        "default",
        t(dataTypes.duration),
        () => new types.Duration(0, 0, 0),
    ],
    [
        "duration 1 2 3",
        "default",
        t(dataTypes.duration),
        () => new types.Duration(1, 2, 3),
    ],
    [
        "duration negative",
        "default",
        t(dataTypes.duration),
        () => new types.Duration(-1, -2, -3n),
    ],
    [
        "duration 1-byte and 2-byte vints",
        "default",
        t(dataTypes.duration),
        () => new types.Duration(63, 64, -64),
    ],
    [
        "duration max",
        "default",
        t(dataTypes.duration),
        () => new types.Duration(2147483647, 2147483647, 2n ** 63n - 1n),
    ],
    [
        "duration min",
        "default",
        t(dataTypes.duration),
        () => new types.Duration(-2147483648, -2147483648, -(2n ** 63n)),
    ],
    [
        "duration Long nanoseconds",
        "default",
        t(dataTypes.duration),
        () => new types.Duration(0, 0, Long.fromString("1234567890123")),
    ],
    [
        "duration from string",
        "default",
        t(dataTypes.duration),
        () => types.Duration.fromString("1y2mo3w4d5h6m7s8ms9us10ns"),
    ],
    // TODO: a string is rejected, but Duration.fromString can read "1h".
    // Accept a string.
    ["duration string", "default", t(dataTypes.duration), () => "1h"],
    ["duration number", "default", t(dataTypes.duration), () => 5],
    [
        "custom duration negative",
        "default",
        t(dataTypes.custom, "org.apache.cassandra.db.marshal.DurationType"),
        () => new types.Duration(-1, -2, -3n),
    ],
    [
        "custom duration max",
        "default",
        t(dataTypes.custom, "org.apache.cassandra.db.marshal.DurationType"),
        () => new types.Duration(2147483647, 2147483647, 2n ** 63n - 1n),
    ],
    // TODO: a string is rejected. See "duration string".
    [
        "custom duration string",
        "default",
        t(dataTypes.custom, "org.apache.cassandra.db.marshal.DurationType"),
        () => "1h",
    ],
];

/**
 * Encodes the value of a case with `encode`.
 * @returns `{ hex }`, with `hex: null` for a null value, `{ unset: true }` for an unset value,
 * or `{ error: [class name, message] }`
 */
function encodeCase(encoders, [, encoderName, type, value]) {
    // A value function that throws is a mistake in the case. Do not catch it.
    const input = value();
    try {
        const bytes = encoders[encoderName].encode(input, type);
        // encode gives undefined for an unset value.
        if (bytes === undefined) {
            return { unset: true };
        }
        return { hex: bytes === null ? null : bytes.toString("hex") };
    } catch (err) {
        return { error: [err.constructor.name, err.message] };
    }
}

module.exports = { cases, makeEncoders, encodeCase };
