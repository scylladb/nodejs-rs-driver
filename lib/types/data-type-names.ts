import util = require("util");
import errors = require("../errors");
import { dataTypes } from "./index";

/**
 * Map of data types by code.
 * This module builds it at load time, from `dataTypes` of the `types` module.
 * For this reason, the `types` module must not load this module,
 * directly or through other modules.
 * @ignore
 */
const _dataTypesByCode: { [code: number]: string } = (function () {
    const result: { [code: number]: string } = {};
    for (const key in dataTypes) {
        if (!Object.prototype.hasOwnProperty.call(dataTypes, key)) {
            continue;
        }
        const val = (dataTypes as { [key: string]: any })[key];
        if (typeof val !== "number") {
            continue;
        }
        result[val] = key;
    }
    return result;
})();

/**
 * Gets the data type name for a given type definition.
 * The decoder of the `vector` type uses it.
 * @ignore
 * @throws {ArgumentError}
 */
export function getDataTypeNameByCode(item: any): string {
    if (!item || typeof item.code !== "number") {
        throw new errors.ArgumentError("Invalid signature type definition");
    }
    const typeName = _dataTypesByCode[item.code];
    if (!typeName) {
        throw new errors.ArgumentError(
            util.format("Type with code %d not found", item.code),
        );
    }
    if (!("info" in item) || !item.info) {
        return typeName;
    }
    // special case for vector
    if (
        item.code === dataTypes.custom &&
        "customTypeName" in item &&
        item.customTypeName === "vector"
    ) {
        return (
            "vector<" +
            getDataTypeNameByCode(item.info[0]) +
            ", " +
            item.info[1] +
            ">"
        );
    }
    if (Array.isArray(item.info)) {
        return (
            typeName +
            "<" +
            item.info
                .map(function (t: any) {
                    return getDataTypeNameByCode(t);
                })
                .join(", ") +
            ">"
        );
    }
    if (typeof item.info.code === "number") {
        return typeName + "<" + getDataTypeNameByCode(item.info) + ">";
    }
    if (item.code === dataTypes.udt) {
        return item.info.name;
    }
    return typeName;
}
