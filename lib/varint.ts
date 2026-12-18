import type { GrowableBuffer } from "./growable-buffer";

// The varint format of CQL: big-endian two's complement.
// These functions read and write it with native BigInt.
// The writer gives the shortest form. The reader also accepts a longer, sign-extended
// form (0001 is 1, ffff is -1).
// A BigInt literal (123n) and `**` on a BigInt need a newer TypeScript target than
// the one that users of the shipped `.ts` sources can have. So the code uses BigInt(n).

const bigInt8BitsOn = BigInt(0xff);
const bigIntZero = BigInt(0);
const bigIntMinusOne = BigInt(-1);
const bigIntEight = BigInt(8);
const bigIntThirtyTwo = BigInt(32);
/**
 * The decoder reads a value of up to this length, in bytes, in one loop.
 * The loop copies the whole result at each step of 4 bytes.
 * For 64 bytes, the loop has at most 16 steps. Thus, the copies cost little.
 */
const varintLoopMaxLength = 64;

/**
 * Reads a varint.
 * @param bytes The bytes of the value. They must not be empty:
 * the empty value is not a number. A caller that has to accept it
 * checks for it before the call.
 * @returns The value.
 * @throws TypeError for no bytes.
 * @internal
 * @ignore
 */
function decodeVarintAsBigInt(bytes: Buffer): bigint {
    // An operation on a BigInt costs much more than on a number.
    // Thus, read the bytes as numbers of up to 32 bits,
    // and make one BigInt from each of them.
    const length = bytes.length;
    if (length === 0) {
        throw new TypeError("A varint needs at least one byte");
    }
    if (length > varintLoopMaxLength) {
        return decodePart(bytes, 0, length, true);
    }
    // The first 1 to 4 bytes hold the sign: read them as a signed number.
    // The shifts and the ORs keep this sign.
    let offset = length % 4 || 4;
    let result = BigInt(bytes.readIntBE(0, offset));
    for (; offset < length; offset += 4) {
        result =
            (result << bigIntThirtyTwo) | BigInt(bytes.readUInt32BE(offset));
    }
    return result;
}

/**
 * Decodes the bytes from start to end of a varint value as a BigInt.
 *
 * A loop that adds 4 bytes at each step copies the whole result at each step.
 * Thus, for a long value, its time grows with the square of the length.
 * This function decodes the two halves of the bytes separately,
 * and then joins them with one shift and one OR.
 * Each level of halves copies all the bytes one time,
 * and there are about log2(length / 64) levels.
 * @param bytes
 * @param start
 * @param end
 * @param signed true for the first part of a value, which holds the sign.
 * The other parts are unsigned.
 * @private
 */
function decodePart(
    bytes: Buffer,
    start: number,
    end: number,
    signed: boolean,
): bigint {
    const length = end - start;
    if (length <= varintLoopMaxLength) {
        // The same loop as in decodeVarintAsBigInt, for a part of the bytes.
        const headLength = length % 4 || 4;
        let result = BigInt(
            signed
                ? bytes.readIntBE(start, headLength)
                : bytes.readUIntBE(start, headLength),
        );
        for (let offset = start + headLength; offset < end; offset += 4) {
            result =
                (result << bigIntThirtyTwo) |
                BigInt(bytes.readUInt32BE(offset));
        }
        return result;
    }
    // Only the high half can hold the sign.
    // The low half is unsigned, and the shift leaves zero bits for it.
    const lowLength = Math.floor(length / 2);
    const middle = end - lowLength;
    const high = decodePart(bytes, start, middle, signed);
    const low = decodePart(bytes, middle, end, false);
    return (high << BigInt(lowLength * 8)) | low;
}

// The writer of a value that is a safe integer does not use a BigInt for the bytes.
// The bounds are 2^53 and -(2^53): the writer does not take them.
const minSafe = BigInt(-9007199254740992);
const maxSafe = BigInt(9007199254740992);

/**
 * @param m The value for a non-negative number, and -value - 1 for a negative one.
 *     It is below 2^53.
 * @returns The number of bytes of the shortest two's complement form: 1 to 7.
 */
function byteLengthOfSafeInteger(m: number): number {
    if (m < 128) return 1;
    if (m < 32768) return 2;
    if (m < 8388608) return 3;
    if (m < 2147483648) return 4;
    if (m < 549755813888) return 5;
    if (m < 140737488355328) return 6;
    return 7;
}

/**
 * Writes a varint at `start` in `out`. It makes room for the bytes.
 * @returns The offset after the bytes.
 * @internal
 * @ignore
 */
function appendVarintAsBigInt(
    out: GrowableBuffer,
    start: number,
    value: bigint,
): number {
    if (value > minSafe && value < maxSafe) {
        // The bytes of a safe integer go through a number, which is faster than the shifts of a BigInt.
        const n = Number(value);
        const m = n < 0 ? -n - 1 : n;
        const nb = byteLengthOfSafeInteger(m);
        out.ensure(start, nb);
        if (nb <= 6) {
            out.buffer.writeIntBE(n, start, nb);
        } else {
            // writeIntBE writes 6 bytes at most: 3 bytes for the high part, and 4 for the low part.
            const hi = Math.floor(n / 4294967296);
            out.buffer.writeIntBE(hi, start, 3);
            out.buffer.writeUInt32BE(n - hi * 4294967296, start + 3);
        }
        return start + nb;
    }
    // The value is not a safe integer, so it is not 0 or -1.
    // Write the bytes from the lowest one, and then reverse them.
    let end = start;
    if (value > bigIntZero) {
        while (value !== bigIntZero) {
            out.ensure(end, 1);
            out.buffer[end++] = Number(value & bigInt8BitsOn);
            value = value >> bigIntEight;
        }

        if (out.buffer[end - 1] > 0x7f) {
            // Positive value needs a padding
            out.ensure(end, 1);
            out.buffer[end++] = 0;
        }
    } else {
        while (value !== bigIntMinusOne) {
            out.ensure(end, 1);
            out.buffer[end++] = Number(value & bigInt8BitsOn);
            value = value >> bigIntEight;
        }

        if (out.buffer[end - 1] <= 0x7f) {
            // Negative value needs a padding
            out.ensure(end, 1);
            out.buffer[end++] = 0xff;
        }
    }

    const buf = out.buffer;
    for (let i = start, j = end - 1; i < j; i++, j--) {
        const b = buf[i];
        buf[i] = buf[j];
        buf[j] = b;
    }
    return end;
}

export { decodeVarintAsBigInt, appendVarintAsBigInt };
