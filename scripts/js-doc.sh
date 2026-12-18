#!/bin/sh
# Compiles the TypeScript sources, then writes the API documentation with JSDoc.
# Run it with "npm run js-doc".
# npm starts it in the repository root, with node_modules/.bin in PATH.
set -e

tsc -p tsconfig.build.json --noEmitOnError false
jsdoc ./lib -r -c js-doc-config.js
