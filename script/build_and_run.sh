#!/bin/sh
set -eu
CDPATH='' cd -- "$(dirname -- "$0")/.."
if [ "${1:-}" = riftfall ]; then
    shift
    exec ./rend riftfall native "$@"
fi
if [ "${1:-}" = ota ]; then
    shift
    exec ./rend ota start "$@"
fi
exec ./rend dev --restart "$@"
