#!/bin/sh
# Formats the code, then runs the Rust and JavaScript static checks.
# Run it with "npm run pre-push".
# npm starts it in the repository root, with node_modules/.bin in PATH.
set -e

npm run prettier
cargo fmt
npm run full-clippy
napi build --platform
npm run eslint-fix
