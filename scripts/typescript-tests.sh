#!/bin/sh
# Puts the packed driver into test/typescript/node_modules.
# Then compiles the TypeScript tests, generates a test of the whole API, and compiles it.
# Run it with "npm run typescript-tests".
# npm starts it in the repository root, with node_modules/.bin in PATH.
set -e

node scripts/pack-for-typescript-tests.js
cd test/typescript
rm -f generated.ts *.js
tsc -p .
node -e "require('./api-generation-test').generate()" > generated.ts
tsc -p .
