#!/bin/bash
# Prints the package folders whose package.json version isn't on npm yet, in publish order
# (cli and sky first: new apps depend on them; then create-app; then sleeksky).
set -euo pipefail
cd "$(dirname "$0")/.."
for p in cli sky create-app sleeksky; do
  name=$(node -p "require('./packages/$p/package.json').name")
  version=$(node -p "require('./packages/$p/package.json').version")
  if npm view "$name@$version" version >/dev/null 2>&1; then
    echo "$name@$version is on npm" >&2
  else
    echo "$name@$version is new" >&2
    echo "$p"
  fi
done
