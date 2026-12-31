"use strict";

/**
 * Code of the process warning that the mapper emits.
 * Use it to filter the warning, for example with `--disable-warning=<code>`.
 * @ignore
 */
const WARNING_CODE = "NODEJS_RS_DRIVER_MAPPER_UNSUPPORTED";

let warned = false;

/**
 * Warns that the mapper is not supported yet.
 * The warning is emitted once for each copy of this module.
 * Many mappers in one thread give one warning.
 * A worker thread loads its own copy, so it warns on its own.
 * @ignore
 */
function warnUnsupportedOnce() {
    if (warned) {
        return;
    }
    warned = true;
    process.emitWarning(
        "The mapper is not supported yet. It can fail or return wrong results.",
        {
            code: WARNING_CODE,
            detail: "See https://github.com/scylladb/nodejs-rs-driver/issues/262 for the known problems.",
        },
    );
}

module.exports = { WARNING_CODE, warnUnsupportedOnce };
