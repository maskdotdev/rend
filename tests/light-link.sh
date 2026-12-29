#!/bin/sh
# Checks the linker script of the low memory build: the order of its arguments, and that it never runs itself.
# Usage: sh tests/light-link.sh
set -eu
CDPATH='' cd -- "$(dirname -- "$0")/.."
link=$PWD/tools/export/light-link
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
fail() { echo "light-link: $1" >&2; exit 1; }

[ -x "$link" ] || fail 'run chmod +x tools/export/light-link'

# The linker gets its own arguments first and the limits last, where they win.
ln -s /bin/echo "$dir/my echo"
said=$(REND_LIGHT_LD="$dir/my echo" sh "$link" 'a b.o' --max-memory=9 -o out)
[ "$said" = 'a b.o --max-memory=9 -o out -z stack-size=65536 --max-memory=131072' ] || fail "passed on: $said"

refuses() {
    if REND_LIGHT_LD=$1 sh "$link" a.o > "$dir/out" 2> "$dir/err"; then fail "accepted $1"; fi
    [ ! -s "$dir/out" ] || fail "wrote something for $1"
    grep -qF "$2" "$dir/err" || fail "said about $1: $(cat "$dir/err")"
}
refuses /no/linker 'cannot find /no/linker. Set BLOOD_WASM_LD'
ln -s "$link" "$dir/wasm-ld"
refuses "$link" 'must name the real wasm-ld'
refuses "$dir/wasm-ld" 'must name the real wasm-ld'
echo 'The linker script puts its limits last and refuses to run itself'
