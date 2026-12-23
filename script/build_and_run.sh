#!/bin/sh
set -eu
CDPATH='' cd -- "$(dirname -- "$0")/.."
exec ./rend dev --restart "$@"
