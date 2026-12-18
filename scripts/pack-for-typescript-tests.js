"use strict";

// Puts the files that `npm pack` would publish into
// test/typescript/node_modules/@scylladb/driver.
// The TypeScript tests then import "@scylladb/driver" and compile against the package
// as users install it, not against the sources in the repository.
// Because it packs the built files, run `npm run build:ts` first.
//
// It checks each TypeScript source in lib/ against the package. It fails when the package
// has the source, or when it does not have the emitted .js and .d.ts of the source.
//
// Usage: node scripts/pack-for-typescript-tests.js

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const target = path.join(
    root,
    "test",
    "typescript",
    "node_modules",
    "@scylladb",
    "driver",
);

// TypeScript and Node.js read these files. The script copies them, because
// TypeScript resolves a symbolic link to its real path, which is in the repository.
const copiedExtensions = new Set([".js", ".ts", ".json"]);

function packedFiles() {
    const output = execFileSync("npm", ["pack", "--dry-run", "--json"], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
    });
    // npm 12 prints an object with the package name as its key. Older versions print an array.
    return Object.values(JSON.parse(output))[0].files.map((file) => file.path);
}

// Returns the TypeScript sources in lib/, as paths relative to the repository root.
function typeScriptSources() {
    return fs
        .readdirSync(path.join(root, "lib"), { recursive: true })
        .map((file) => path.posix.join("lib", file.split(path.sep).join("/")))
        .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"));
}

function checkPackage(files) {
    const packed = new Set(files);
    const problems = [];
    for (const source of typeScriptSources()) {
        if (packed.has(source)) {
            problems.push(
                `${source} is in the package, but users must get its declarations`,
            );
        }
        const base = source.slice(0, -".ts".length);
        for (const output of [`${base}.js`, `${base}.d.ts`]) {
            if (!packed.has(output)) {
                problems.push(`${output} is not in the package`);
            }
        }
    }
    if (problems.length > 0) {
        throw new Error(
            `The package does not pass the checks:\n  ${problems.join("\n  ")}`,
        );
    }
}

function main() {
    const files = packedFiles();
    checkPackage(files);

    fs.rmSync(target, { recursive: true, force: true });
    for (const file of files) {
        const source = path.join(root, file);
        const destination = path.join(target, file);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        if (copiedExtensions.has(path.extname(file))) {
            fs.copyFileSync(source, destination);
        } else {
            // For example, the native binary, which is large.
            fs.symlinkSync(source, destination);
        }
    }
    console.log(`Put ${files.length} packed files in ${target}`);
}

main();
