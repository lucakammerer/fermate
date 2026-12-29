#!/bin/sh
# Puts the checks into the folder $1 with a version of the program.
set -e
from=$(dirname "$0")
mkdir -p "$1/packages/cli/src/zz" "$1/apps/web/src/lib/zz" "$1/zz"
cp "$from"/cli/*.ts "$1/packages/cli/src/zz/"
cp "$from"/web/*.ts "$1/apps/web/src/lib/zz/"
cp "$from"/cross/*.mjs "$1/zz/"
