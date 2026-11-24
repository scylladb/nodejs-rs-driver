#!/bin/sh
# Compiles the TypeScript tests, then generates a test of the whole API and compiles it.
# Run it with "npm run typescript-tests".
# npm starts it in the repository root, with node_modules/.bin in PATH.
set -e

cd test/typescript
rm -f generated.ts *.js
tsc -p .
node -e "require('./api-generation-test').generate()" > generated.ts
tsc -p .
