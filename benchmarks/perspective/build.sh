#!/bin/sh
# Build three offline pages with one Blood cartridge. Only the middle build uses a depth buffer.
# Usage: benchmarks/perspective/build.sh [output-directory]
set -eu
from=$PWD
CDPATH='' cd -- "$(dirname -- "$0")/../.."
case ${1:-} in
    '') out=$PWD/.rend/perspective ;;
    /*) out=$1 ;;
    *) out=$from/$1 ;;
esac
mkdir -p "$out"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

tool=$(./rend projects-path)
page() { "$tool" "$PWD" "$PWD" cartridge-page sunskip "$1" "$2"; }
page "$dir/before.html" platform/export/boot.mjs > "$dir/said"
page "$out/Sunskip-Depth.html" benchmarks/perspective/boot.mjs
page "$out/Sunskip.html" platform/export/boot.mjs
if cmp -s "$dir/before.html" "$out/Sunskip-Depth.html"; then
    echo 'The perspective entry must produce a different player.' >&2
    exit 1
fi
cmp "$dir/before.html" "$out/Sunskip.html" || { echo 'The perspective scene changed the ordinary page.' >&2; exit 1; }
