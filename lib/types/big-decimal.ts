import utils = require("../utils");
import { GrowableBuffer } from "../growable-buffer";
import { appendVarintAsBigInt, decodeVarintAsBigInt } from "../varint";

// The code avoids BigInt literals (10n) and `**` on a BigInt: users of the shipped
// `.ts` sources can have a TypeScript target that does not allow them.
const bigIntZero = BigInt(0);
const bigIntTen = BigInt(10);

const CHAR_0 = 48;
const CHAR_9 = 57;
const CHAR_PLUS = 43;
const CHAR_MINUS = 45;
const CHAR_POINT = 46;
const CHAR_E_LOWER = 101;
const CHAR_E_UPPER = 69;
const MAX_INT32 = 2147483647;
const MIN_INT32 = -2147483648;
// With this exponent or a larger one, the scale is outside the range of an int32
// even for the longest text that a string can hold.
const MAX_EXPONENT = 4294967295;

function invalidDecimal(text: string): TypeError {
    return new TypeError(`Invalid decimal value: ${JSON.stringify(text)}`);
}

function scaleOutOfRange(text: string): TypeError {
    return new TypeError(
        `The scale of the decimal value ${JSON.stringify(text)} is outside the range of a 32-bit integer`,
    );
}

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
     * Returns a BigDecimal representation of the string.
     * The text is a decimal number: an optional sign, digits with at most one point,
     * and an optional exponent (`e` or `E`, an optional sign, and digits).
     * Spaces at the start and at the end are ignored.
     * An exponent goes into the scale: `"1.5E+3"` has the unscaled value 15 and the scale -2.
     * @throws {TypeError} When the text is empty, is not a decimal number, or its scale is
     *     outside the range of a 32-bit integer.
     */
    static fromString(value: string): BigDecimal {
        if (!value) {
            throw new TypeError("Invalid null or undefined value");
        }
        value = value.trim();
        const length = value.length;
        // One pass: it checks each character, and it records where the point and the exponent are.
        let index = 0;
        let code = value.charCodeAt(0);
        if (code === CHAR_PLUS || code === CHAR_MINUS) {
            index = 1;
        }
        const digitsStart = index;
        let pointIndex = -1;
        let exponentIndex = -1;
        for (; index < length; index++) {
            code = value.charCodeAt(index);
            if (code >= CHAR_0 && code <= CHAR_9) {
                continue;
            }
            if (code === CHAR_POINT && pointIndex < 0) {
                pointIndex = index;
            } else if (code === CHAR_E_LOWER || code === CHAR_E_UPPER) {
                exponentIndex = index;
                break;
            } else {
                throw invalidDecimal(value);
            }
        }
        const mantissaEnd = exponentIndex < 0 ? length : exponentIndex;
        const hasPoint = pointIndex >= 0;
        // A point alone, and a sign alone, have no digits.
        if (mantissaEnd - digitsStart - (hasPoint ? 1 : 0) === 0) {
            throw invalidDecimal(value);
        }
        let exponent = 0;
        if (exponentIndex >= 0) {
            index = exponentIndex + 1;
            code = value.charCodeAt(index);
            const negative = code === CHAR_MINUS;
            if (negative || code === CHAR_PLUS) {
                index++;
            }
            if (index === length) {
                throw invalidDecimal(value);
            }
            for (; index < length; index++) {
                code = value.charCodeAt(index);
                if (code < CHAR_0 || code > CHAR_9) {
                    throw invalidDecimal(value);
                }
                exponent = exponent * 10 + (code - CHAR_0);
                // No scale in the range of an int32 can come from a larger exponent.
                if (exponent > MAX_EXPONENT) {
                    throw scaleOutOfRange(value);
                }
            }
            if (negative) {
                exponent = -exponent;
            }
        }
        let scale = -exponent;
        let digits =
            exponentIndex < 0 ? value : value.substring(0, mantissaEnd);
        if (hasPoint) {
            scale += mantissaEnd - 1 - pointIndex;
            digits =
                value.substring(0, pointIndex) +
                value.substring(pointIndex + 1, mantissaEnd);
        }
        if (scale > MAX_INT32 || scale < MIN_INT32) {
            throw scaleOutOfRange(value);
        }
        return new BigDecimal(BigInt(digits), scale);
    }

    /**
     * Returns a BigDecimal representation of the Number.
     * The scale is the one of the shortest text of the number: `1e-7` has the scale 7.
     * @throws {TypeError} When the number is NaN or an infinity.
     */
    static fromNumber(value: number): BigDecimal {
        if (!Number.isFinite(value)) {
            throw new TypeError(
                `Invalid decimal value: ${value}. NaN and the infinities have no decimal value`,
            );
        }
        return BigDecimal.fromString(value.toString());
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
