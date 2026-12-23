#!/bin/sh
# Builds and runs tests/native-player.c for both control profiles, with a stand-in game and no window.
# From anywhere: sh tests/native-player.sh
set -eu
[ $# = 0 ] || { echo 'Usage: tests/native-player.sh' >&2; exit 2; }
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

for arcade in 0 1; do
    cat >"$dir/cartridge.h" <<EOF
#define REND_ID "org.rend.test"
#define REND_TITLE "Player test"
#define REND_MATERIAL {1.0f, 1.0f, 1.0f, 0.0f}
#define REND_ARCADE $arcade
EOF
    sprites=
    [ $arcade = 0 ] || sprites=-DREND_SPRITES=1
    # main.c is included by the test.
    # shellcheck disable=SC2046,SC2086
    cc -O1 -g -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all \
        -DREND_PLAYER=1 $sprites -I"$dir" -I"$root/platform/desktop" "$root/tests/native-player.c" \
        "$root/platform/desktop/frame.c" -o "$dir/native-player" $(pkg-config --cflags --libs sdl3)
    mkdir "$dir/saves-$arcade"
    "$dir/native-player" "$dir/saves-$arcade/"
done
