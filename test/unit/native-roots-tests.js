"use strict";

const { assert } = require("chai");
const fs = require("fs");
const path = require("path");

/**
 * The root check of native code, part 2.
 *
 * A strong N-API reference is a GC root. If native code keeps one to a JS object that user code
 * can extend, a user object on it that reaches the `Client` keeps the dropped `Client` alive, with
 * its connections. This was issue #701.
 *
 * Part 1 is clippy: `clippy.toml` bans the napi-rs types and functions that make such a
 * reference. Each allowed use has an `#[expect]` with its reason, and `src/root_ban_canaries.rs`
 * keeps each ban path from going quiet.
 *
 * This test counts what clippy cannot check, in the code of `src/` and in `Cargo.toml` (comments
 * excluded):
 * - `unsafe impl Send` and `unsafe impl Sync`. A JS handle is valid on the JS thread only. A type
 *   that claims `Send` or `Sync` can carry one into a Tokio future, where its drop is a data race
 *   with the JS thread. Clippy has no lint for this.
 * - the names of the ban lints. One `#[allow]` or `#[expect]` of them on a module turns the ban
 *   off for a whole file, and clippy stays green. So the count must be exact: one for each allowed
 *   site, and one for each canary.
 * - `clippy::all` and `clippy::style`, which contain the ban lints.
 * - `warnings` in an `allow` or an `expect`, and as a key of `[lints.rust]`. It turns off each
 *   lint, the bans too.
 * - the lint of an unfulfilled expectation. An `allow` of it turns off the canaries, and the
 *   `#[expect]` of each allowed site stops failing when its site goes away.
 * - the names of the type aliases `LogCallback` and `Tsfn`. Each one names a banned type, and the
 *   `#[expect]` on the alias allows each later use of the alias. So each use is counted.
 *
 * When a count changes, check the new site, then change the count here, with the reason.
 */
const PATTERNS = {
    "unsafe impl Send/Sync": /\bunsafe\s+impl\b[^{]*\b(Send|Sync)\b/g,
    "disallowed_types/methods": /\bdisallowed_(types|methods)\b/g,
    "clippy::all/style": /\bclippy::(all|style)\b|^\s*(all|style)\s*=/gm,
    // Up to the first `)`, so that a list over several lines is matched too.
    "allow/expect of warnings":
        /\b(allow|expect)\s*\([^)]*\bwarnings\b|^\s*warnings\s*=\s*["{]/gm,
    "unfulfilled expectations": /\bunfulfilled_lint_expectations\b/g,
    LogCallback: /\bLogCallback\b/g,
    Tsfn: /\bTsfn\b/g,
};

const EXPECTED = {
    // `DeferredPtr` of the async bridge: a raw promise handle that the bridge settles on the JS
    // thread only.
    "unsafe impl Send/Sync": 1,
    // 7 allowed sites, each with its reason: the log callback, the registry of class
    // constructors and its `create_ref`, the threadsafe function of the async bridge (its type
    // and its build), and the 2 `#[napi]` classes. Plus the 20 canaries.
    "disallowed_types/methods": 27,
    "clippy::all/style": 0,
    "allow/expect of warnings": 0,
    "unfulfilled expectations": 0,
    // The alias of the allowed `FunctionRef` of the log callback: its definition, the field of a
    // registered callback, the list of callbacks for one log event, and the argument of
    // `setup_logging`.
    LogCallback: 4,
    // The alias of the allowed `ThreadsafeFunction` of the async bridge: its definition, the field
    // that holds it, and the argument of `set_tsfn`.
    Tsfn: 3,
};

const ROOT = path.join(__dirname, "../..");

function rustFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            return rustFiles(full);
        }
        return entry.name.endsWith(".rs") ? [full] : [];
    });
}

/** The text of a file without its comment lines. */
function code(file, commentPrefix) {
    return fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !line.trim().startsWith(commentPrefix))
        .join("\n");
}

/** Each pattern: the count in the given texts, and the files with a match. */
function count(texts) {
    const result = {};
    for (const [name, pattern] of Object.entries(PATTERNS)) {
        result[name] = { count: 0, files: [] };
        for (const [file, text] of texts) {
            const matches = text.match(pattern) || [];
            if (matches.length > 0) {
                result[name].count += matches.length;
                result[name].files.push(`${file}: ${matches.length}`);
            }
        }
    }
    return result;
}

describe("Native roots of JS objects", function () {
    it("should keep the counts of the root check", function () {
        const texts = rustFiles(path.join(ROOT, "src")).map((file) => [
            path.relative(ROOT, file),
            code(file, "//"),
        ]);
        texts.push(["Cargo.toml", code(path.join(ROOT, "Cargo.toml"), "#")]);
        const found = count(texts);
        for (const [name, expected] of Object.entries(EXPECTED)) {
            assert.strictEqual(
                found[name].count,
                expected,
                `${name}: found in ${JSON.stringify(found[name].files)}`,
            );
        }
    });

    it("should match the usual forms", function () {
        const sample = [
            ["a.rs", "unsafe impl<T> Send for Holder<T> {}"],
            ["b.rs", "unsafe impl Sync for Holder {}"],
            ["c.rs", "#[allow(dead_code, clippy::disallowed_types)]"],
            ["d.rs", "#[cfg_attr(test, expect(clippy::disallowed_methods))]"],
            ["e.rs", "#![allow(clippy::all)]"],
            ["f.rs", "#[expect(clippy::style)]"],
            ["Cargo.toml", '[lints.clippy]\ndisallowed_types = "allow"'],
            ["Cargo.toml", '[lints.clippy]\nstyle = "allow"'],
            ["g.rs", "#![allow(warnings)]"],
            [
                "h.rs",
                "#[cfg_attr(test, expect(\n    dead_code,\n    warnings,\n))]",
            ],
            ["Cargo.toml", '[lints.rust]\nwarnings = { level = "allow" }'],
            ["i.rs", "#[allow(unfulfilled_lint_expectations)]"],
            [
                "Cargo.toml",
                '[lints.rust]\nunfulfilled_lint_expectations = "allow"',
            ],
            ["j.rs", "fn f(callback: LogCallback, tsfn: Tsfn) {}"],
            // Not counted: a `deny`, a variable, and a name that only contains an alias name.
            [
                "k.rs",
                "#![deny(warnings)]\nwarnings = 1;\nfn set_tsfn(tsfn: Tsfns) {}",
            ],
        ];
        const found = count(sample);
        assert.strictEqual(found["unsafe impl Send/Sync"].count, 2);
        assert.strictEqual(found["disallowed_types/methods"].count, 3);
        assert.strictEqual(found["clippy::all/style"].count, 3);
        assert.strictEqual(found["allow/expect of warnings"].count, 3);
        assert.strictEqual(found["unfulfilled expectations"].count, 2);
        assert.strictEqual(found.LogCallback.count, 1);
        assert.strictEqual(found.Tsfn.count, 1);
    });
});
