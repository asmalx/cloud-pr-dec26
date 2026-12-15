#!/usr/bin/env bash
# Аналог mbt build: збирає застосунки UI5 + launchpad у dist/ (assets для Worker)
set -euo pipefail
mkdir -p dist/apps && rm -rf dist/*  && mkdir -p dist/apps && cp launchpad/* dist/
for a in helloworld suppliers; do (cd apps/$a && npx ui5 build --dest ../../dist/apps/$a --clean-dest); done
