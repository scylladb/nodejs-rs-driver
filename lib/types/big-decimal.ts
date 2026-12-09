import utils = require("../utils");
import { GrowableBuffer } from "../growable-buffer";
import { appendVarintAsBigInt, decodeVarintAsBigInt } from "../varint";

// The code avoids BigInt literals (10n) and `**` on a BigInt: users of the shipped
// `.ts` sources can have a TypeScript target that does not allow them.
const bigIntZero = BigInt(0);
const bigIntTen = BigInt(10);

/**
 * @returns 10 to the power of `exponent`, exactly. The exponent is a non-negative integer.
 */
function powerOfTen(exponent: number): bigint {
    let result = BigInt(1);
    let base = bigIntTen;
    // Square and multiply: it needs about log2(exponent) steps.
    for (let e = exponent; e > 0; e = Math.floor(e / 2)) {
        if (e % 2 === 1) {
            result *= base;
        }
        base *= base;
    }
    return result;
}

/**
 * @returns The value times 10 to the power of `diffScale`.
 * A zero stays zero, and it does not need the power, which can be very large.
 */
function rescale(value: bigint, diffScale: number): bigint {
    return value === bigIntZero ? value : value * powerOfTen(diffScale);
}

/** @module types */

/**
 * The `BigDecimal` class provides operations for
 * arithmetic, scale manipulation, rounding, comparison and
 * format conversion. The {@link #toString} method provides a
 * canonical representation of a `BigDecimal`.
 */
class BigDecimal {
    /**
     * @private
     */
    #intVal: bigint;
    /**
     * @private
     */
    #scale: number;

    /**
     * Constructs an immutable arbitrary-precision signed decimal number.
     * A `BigDecimal` consists of an arbitrary precision integer (a `bigint`)
     * *unscaled value* and a 32-bit integer *scale*. If zero
     * or positive, the scale is the number of digits to the right of the
     * decimal point. If negative, the unscaled value of the number is
     * multiplied by ten to the power of the negation of the scale. The
     * value of the number represented by the `BigDecimal` is
     * therefore (unscaledValue x 10^(-scale)).
     *
     * @param unscaledValue The integer part of the decimal.
     *     A `number` is truncated to an integer. NaN and an infinity give 0.
     * @param scale The scale of the decimal.
     */
    constructor(unscaledValue: bigint | number, scale: number) {
        if (typeof unscaledValue === "number") {
            unscaledValue = Number.isFinite(unscaledValue)
                ? BigInt(Math.trunc(unscaledValue))
                : bigIntZero;
        }
        this.#intVal = unscaledValue;
        this.#scale = scale;
    }

    /**
     * Returns the BigDecimal representation of a buffer composed of the scale (int32BE) and the unscaled value (signed varint BE)
     * @throws {TypeError} When the buffer is too short for the scale.
     * @throws {TypeError} When the buffer has a scale, but its unscaled value is empty.
     */
    static fromBuffer(buf: Buffer): BigDecimal {
        if (buf.length < 4) {
            throw new TypeError(
                `The scale of a decimal value needs 4 bytes, got ${buf.length}`,
            );
        }
        // A scale without an unscaled value is malformed.
        // But some versions of ScyllaDB and Cassandra accept it on write.
        if (buf.length === 4) {
            throw new TypeError(
                "The unscaled value of a decimal value is empty",
            );
        }
        const scale = buf.readInt32BE(0);
        const unscaledValue = decodeVarintAsBigInt(buf.subarray(4));
        return new BigDecimal(unscaledValue, scale);
    }

    /**
     * Returns a buffer representation composed of the scale as a BE int 32 and the unscaled value as a signed BE varint
     */
    static toBuffer(value: BigDecimal): Buffer {
        const out = new GrowableBuffer(16);
        const end = BigDecimal.appendTo(value, out, 0);
        return Buffer.from(out.buffer.subarray(0, end));
    }

    /**
     * Writes the scale as a BE int 32 and the unscaled value as a signed BE varint, at `start` in `out`.
     * @returns The offset after the bytes.
     * @internal
     * @ignore
     */
    static appendTo(
        value: BigDecimal,
        out: GrowableBuffer,
        start: number,
    ): number {
        out.ensure(start, 4);
        out.buffer.writeInt32BE(value.#scale, start);
        return appendVarintAsBigInt(out, start + 4, value.#intVal);
    }

    /**
     * Returns a BigDecimal representation of the string
     */
    static fromString(value: string): BigDecimal {
        if (!value) {
            throw new TypeError("Invalid null or undefined value");
        }
        value = value.trim();
        // An empty unscaled value ("." or only spaces) is an error, as it was with
        // Integer.fromString. BigInt("") would give 0.
        if (value === "" || value === ".") {
            throw new TypeError("number format error: empty string");
        }
        const scaleIndex = value.indexOf(".");
        let scale = 0;
        if (scaleIndex >= 0) {
            scale = value.length - 1 - scaleIndex;
            value = value.substr(0, scaleIndex) + value.substr(scaleIndex + 1);
        }
        return new BigDecimal(BigInt(value), scale);
    }

    /**
     * Returns a BigDecimal representation of the Number
     */
    static fromNumber(value: number): BigDecimal {
        if (isNaN(value)) {
            return new BigDecimal(bigIntZero, 0);
        }
        let textValue = value.toString();
        if (textValue.indexOf("e") >= 0) {
            // get until scale 20
            textValue = value.toFixed(20);
        }
        return BigDecimal.fromString(textValue);
    }

    /**
     * Returns true if the value of the BigDecimal instance and other are the same
     */
    equals(other: BigDecimal): boolean {
        return other instanceof BigDecimal && this.compare(other) === 0;
    }

    inspect(): string {
        return this.constructor.name + ": " + this.toString();
    }

    notEquals(other: BigDecimal): boolean {
        return !this.equals(other);
    }

    /**
     * Compares this BigDecimal with the given one.
     * @param other The BigDecimal to compare against.
     * @return 0 if they are the same, 1 if the this is greater, and -1
     *     if the given one is greater.
     */
    compare(other: BigDecimal): number {
        const diff = this.subtract(other);
        if (diff.isNegative()) {
            return -1;
        }
        if (diff.isZero()) {
            return 0;
        }
        return +1;
    }

    /**
     * Returns the difference of this and the given BigDecimal.
     * @param other The BigDecimal to subtract from this.
     * @return The BigDecimal result.
     */
    subtract(other: BigDecimal): BigDecimal {
        return this.#combine(other, (a, b) => a - b);
    }

    /**
     * Returns the sum of this and the given BigDecimal.
     * @param other The BigDecimal to sum to this.
     * @return The BigDecimal result.
     */
    add(other: BigDecimal): BigDecimal {
        return this.#combine(other, (a, b) => a + b);
    }

    /**
     * Applies an operation to the unscaled values, after it gives both the higher of the two scales.
     * The value with the lower scale is multiplied by 10 to the power of the scale difference.
     */
    #combine(
        other: BigDecimal,
        operation: (a: bigint, b: bigint) => bigint,
    ): BigDecimal {
        if (this.#scale === other.#scale) {
            return new BigDecimal(
                operation(this.#intVal, other.#intVal),
                this.#scale,
            );
        }
        if (this.#scale < other.#scale) {
            const diffScale = other.#scale - this.#scale;
            return new BigDecimal(
                operation(rescale(this.#intVal, diffScale), other.#intVal),
                other.#scale,
            );
        }
        const diffScale = this.#scale - other.#scale;
        return new BigDecimal(
            operation(this.#intVal, rescale(other.#intVal, diffScale)),
            this.#scale,
        );
    }

    /**
     * Returns true if the current instance is greater than the other
     */
    greaterThan(other: BigDecimal): boolean {
        return this.compare(other) === 1;
    }

    /** Whether this value is negative. */
    isNegative(): boolean {
        return this.#intVal < bigIntZero;
    }

    /** Whether this value is zero. */
    isZero(): boolean {
        return this.#intVal === bigIntZero;
    }

    /**
     * Returns the string representation of this BigDecimal
     */
    toString(): string {
        let intString = this.#intVal.toString();
        if (this.#scale === 0) {
            return intString;
        }
        if (this.#scale < 0) {
            // The value is the unscaled value times 10 to the power of -scale.
            return this.#intVal === bigIntZero
                ? intString
                : intString + utils.stringRepeat("0", -this.#scale);
        }
        let signSymbol = "";
        if (intString.charAt(0) === "-") {
            signSymbol = "-";
            intString = intString.substr(1);
        }
        let separatorIndex = intString.length - this.#scale;
        if (separatorIndex <= 0) {
            // add zeros at the beginning, plus an additional zero
            intString =
                utils.stringRepeat("0", -separatorIndex + 1) + intString;
            separatorIndex = intString.length - this.#scale;
        }
        return (
            signSymbol +
            intString.substr(0, separatorIndex) +
            "." +
            intString.substr(separatorIndex)
        );
    }

    /**
     * Returns a Number representation of this `BigDecimal`.
     */
    toNumber(): number {
        return parseFloat(this.toString());
    }

    /**
     * Returns the string representation.
     * Method used by the native JSON.stringify() to serialize this instance.
     */
    toJSON(): string {
        return this.toString();
    }
}

export = BigDecimal;
