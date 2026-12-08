"use strict";
const assert = require("assert");
const types = require("../../lib/types");
const Encoder = require("../../lib/encoder");

describe("Tuple", function () {
    const Tuple = types.Tuple;
    describe("#constructor()", function () {
        it("should throw an error when no arguments are provided", function () {
            assert.throws(() => new Tuple(), TypeError);
        });
    });
    describe("#get()", function () {
        it("should return the element at position", function () {
            const t = new Tuple("first", "second");
            assert.strictEqual(t.get(0), "first");
            assert.strictEqual(t.get(1), "second");
            assert.strictEqual(t.get(2), undefined);
            assert.strictEqual(t.length, 2);
        });
    });
    describe("#toString()", function () {
        it("should return the string of the elements surrounded by parenthesis", function () {
            const id = types.Uuid.random();
            const decimal = types.BigDecimal.fromString("1.2");
            const t = new Tuple(id, decimal, 0);
            assert.strictEqual(
                t.toString(),
                "(" + id.toString() + "," + decimal.toString() + ",0)",
            );
        });
        it("should use the toString of an element, also for a boxed Symbol", function () {
            assert.strictEqual(
                new Tuple(Object(Symbol("x"))).toString(),
                "(Symbol(x))",
            );
        });
        it("should use toString and not Symbol.toPrimitive of an element", function () {
            const element = {
                [Symbol.toPrimitive]: () => "primitive",
                toString: () => "string",
            };
            assert.strictEqual(new Tuple(element).toString(), "(string)");
        });
        it("documents that a null or undefined element throws", function () {
            // BUG (#679): x.toString() throws for a null or undefined element.
            assert.throws(() => new Tuple(null, "x").toString(), TypeError);
            assert.throws(
                () => new Tuple(undefined, "x").toString(),
                TypeError,
            );
        });
    });
    describe("#toJSON()", function () {
        it("should return the string of the elements surrounded by square brackets", function () {
            const id = types.TimeUuid.now();
            const decimal = types.BigDecimal.fromString("-1");
            const t = new Tuple(id, decimal, 1, { z: 1 });
            assert.strictEqual(
                JSON.stringify(t),
                '["' +
                    id.toString() +
                    '","' +
                    decimal.toString() +
                    '",1,{"z":1}]',
            );
        });
    });
    describe("#values()", function () {
        it("should return the Array representation of the Tuple", function () {
            const t = new Tuple("first2", "second2", "third2");
            assert.strictEqual(t.length, 3);
            const values = t.values();
            assert.ok(Array.isArray(values));
            assert.strictEqual(values.length, 3);
            assert.strictEqual(values[0], "first2");
            assert.strictEqual(values[1], "second2");
            assert.strictEqual(values[2], "third2");
        });
        it("when modifying the returned Array the Tuple should not change its values", function () {
            const t = new Tuple("first3", "second3", "third3");
            const values = t.values();
            assert.strictEqual(values.length, 3);
            values[0] = "whatever";
            values.shift();
            assert.strictEqual(t.get(0), "first3");
            assert.strictEqual(t.get(1), "second3");
            assert.strictEqual(t.get(2), "third3");
        });
    });

    describe("fromArray()", () => {
        it("should return a Tuple instance using the Array items as elements", () => {
            [["a"], ["a", "b"], ["a", "b", "c"]].forEach((items) => {
                const tuple = Tuple.fromArray(items);
                // The Array instance should not be the same
                assert.notStrictEqual(tuple.elements, items);
                // The elements should be the same
                assert.deepStrictEqual(tuple.elements, items);
            });
        });
    });

    describe("decoded tuple #toString()", () => {
        const encoder = new Encoder(4, {});
        const typeInfo = {
            code: types.dataTypes.tuple,
            info: [
                { code: types.dataTypes.int },
                { code: types.dataTypes.text },
            ],
        };
        it("documents that a null element throws", () => {
            // A null component has length -1.
            const bytes = Buffer.from("ffffffff0000000178", "hex");
            const tuple = encoder.decode(bytes, typeInfo);
            assert.deepStrictEqual(tuple.elements, [null, "x"]);
            // BUG (#679): x.toString() throws for a null element.
            assert.throws(() => tuple.toString(), TypeError);
        });
        it("documents that a missing element throws", () => {
            // The bytes end after the first component, so the second is missing.
            const bytes = Buffer.from("0000000400000005", "hex");
            const tuple = encoder.decode(bytes, typeInfo);
            assert.deepStrictEqual(tuple.elements, [5, undefined]);
            // BUG (#679): x.toString() throws for an undefined element.
            assert.throws(() => tuple.toString(), TypeError);
        });
    });
});
