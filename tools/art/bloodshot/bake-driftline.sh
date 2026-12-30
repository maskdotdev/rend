#!/usr/bin/env bash
# Renders Driftline's vehicles with Bloodshot, for examples/driftline/art to pack.
#
#   tools/art/bloodshot/bake-driftline.sh BLOODSHOT_CHECKOUT [paths per pixel]
#
# Needs a Mac and a checkout of https://github.com/anomalyco/bloodshot after ./scripts/bloodshot setup.
# Frames go to .rend/driftline-cars/LOOK/fN.png with their coverage in fN_matte.png.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
shot=$(cd "${1:?Give the path of a Bloodshot checkout}" && pwd)
paths=${2:-96}
out="$root/.rend/driftline-cars"
cp "$root/tools/art/bloodshot/driftline_cars.blood" "$shot/src/examples/flagship/driftline_cars.blood"
cd "$shot"
./scripts/bloodshot build driftline_cars
rm -rf "$out"
# look, degrees between frames, then the frames. examples/driftline/art packs every frame it finds here.
render() {
    local dir="$out/$1" picks
    mkdir -p "$dir/matte"
    picks=$(printf ',f%s' $3)
    picks=${picks#,}
    BLOODSHOT_AOV=matte BLOODSHOT_AOV_DIR="$dir/matte" ./target/driftline_cars --stills "$dir" --at "$picks" \
        --size 1800x1800 --set look="$1" --set step="$2" --set spp="$paths" --no-verify > "$dir/log" 2>&1 ||
        { cat "$dir/log" >&2; return 1; }
}
# Two at a time keeps the GPU busy without starving the desktop.
# The player slides through the first 48 degrees and only passes the rest in a spin.
render 0 3 "$(seq -s ' ' 0 16) $(seq -s ' ' 20 4 60)" & player=$!
{ render 1 4 "$(seq -s ' ' 0 7)" && render 2 4 "$(seq -s ' ' 0 7)" && render 3 4 "$(seq -s ' ' 0 7)"; } & rivals=$!
wait $player; wait $rivals
find "$out" -name '*_matte.exr' -print0 | xargs -0 -P 4 -I{} sh -c \
    'd=$(dirname "$(dirname "$1")"); ./scripts/bloodshot image exr2png "$1" --transfer linear --out "$d/$(basename "$1" .exr).png" > /dev/null' _ {}
echo "Rendered $(find "$out" -name 'f*_matte.png' | wc -l | tr -d ' ') frames in $out"
