#!/bin/sh
# Builds and runs tests/native-input.c against a game module. From the repository root:
#   cc -DSTAND_IN -DINPUT_PROBE -shared -fPIC tests/native-module.c -o game.dylib
#   sh tests/native-input.sh game.dylib
set -eu
[ $# = 1 ] || { echo 'Usage: tests/native-input.sh GAME' >&2; exit 2; }
root=$(dirname -- "$0")/..
desktop=$root/platform/desktop
case $(uname) in
    Darwin) gl='-framework OpenGL' ;;
    *) gl='-lGL -ldl' ;;
esac
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

# main.c is included by the test.
# shellcheck disable=SC2046,SC2086
cc -O1 -g -std=c11 -Wall -Wextra -Werror -DGL_SILENCE_DEPRECATION -I"$desktop" \
    "$root/tests/native-input.c" "$desktop/game.c" "$desktop/frame.c" "$desktop/draw.c" "$desktop/io.c" \
    -o "$dir/native-input" $(pkg-config --cflags --libs sdl3) $gl
"$dir/native-input" "$1"
