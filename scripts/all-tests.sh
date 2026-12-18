#!/bin/sh
# Runs the unit, integration and unit-not-supported test suites.
# Run it with "npm run all-tests".
set -e

npm run unit
npm run integration
npm run unit-not-supported
