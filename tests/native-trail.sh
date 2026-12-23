#!/bin/sh
# Builds and runs tests/native-trail.c. It needs no game module and opens no window.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
desktop=$root/platform/desktop
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

# main.c is included by the test.
# shellcheck disable=SC2046
cc -O1 -g -std=c11 -Wall -Wextra -Werror -I"$desktop" \
    "$root/tests/native-trail.c" "$desktop/frame.c" "$desktop/io.c" \
    -o "$dir/native-trail" $(pkg-config --cflags --libs sdl3)
"$dir/native-trail"
