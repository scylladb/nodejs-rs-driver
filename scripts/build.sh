#!/bin/sh
# Builds the native addon, then compiles the TypeScript sources.
# Run it with "npm run build" or "npm run build:test".
# npm starts it in the repository root, with node_modules/.bin in PATH.
# The arguments go to "napi build", for example "--release" or "--target <triple>".
set -e

napi build --platform "$@"
npm run build:ts
