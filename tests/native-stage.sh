#!/bin/sh
# Builds and runs tests/native-stage.c, and tests/native-stage-gl.c on macOS, with a stand-in game.
# GAME is an optional Wispwake module, which must keep its fixed stage:
#   blood build wispwake.frame --dev --emit cdylib -o game.dylib
#   sh tests/native-stage.sh game.dylib
set -eu
[ $# -le 1 ] || { echo 'Usage: tests/native-stage.sh [GAME]' >&2; exit 2; }
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
desktop=$root/platform/desktop
case $(uname) in
    Darwin) ext=dylib; libs='' ;;
    *) ext=so; libs=-ldl ;;
esac
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

flags='-O1 -g -std=c11 -Wall -Wextra -Werror'
# shellcheck disable=SC2086
cc $flags -DSTAND_IN -shared -fPIC "$root/tests/native-stage.c" -o "$dir/stand-in.$ext" $libs
# main.c is included by the test.
# shellcheck disable=SC2046,SC2086
cc $flags -I"$desktop" "$root/tests/native-stage.c" "$desktop/game.c" "$desktop/frame.c" "$desktop/io.c" \
    -o "$dir/native-stage" $(pkg-config --cflags --libs sdl3) $libs
"$dir/native-stage" "$dir/stand-in.$ext" "$@"
[ "$(uname)" = Darwin ] || exit 0

name() { printf '%s/%s.%s' "$dir" "$(printf '%016d' 0 | tr 0 "$1")" "$2"; }
for letter in a b d; do cp "$dir/stand-in.$ext" "$(name $letter $ext)"; done
cp "$root/examples/wispwake/assets/lake.png" "$(name 4 png)"
cp "$root/examples/wispwake/assets/atlas.png" "$(name 5 png)"
cp "$root/engine/shaders/stage.vert" "$(name 7 vert)"
cp "$root/engine/shaders/stage.frag" "$(name 7 frag)"

# Draws plain rectangles, with every attribute and uniform in use.
vertex() {
    cat <<EOF
in uvec4 aRect;
in uvec4 aSource;
in uvec4 aStyle;
uniform $1 uStage;
flat out vec4 vColor;
void main() {
    uint rgba = aStyle.y;
    vColor = vec4(uvec4(rgba >> 24u, rgba >> 16u, rgba >> 8u, rgba) & 255u) / 255.0;
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    vec2 at = (vec2(ivec2(aRect.yz) - 4096) + corner * vec2(aRect.w, aSource.x)) / $2;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}
EOF
}
vertex vec2 uStage >"$(name 2 vert)"
vertex vec2 'vec2(960.0, 540.0)' >"$(name 3 vert)"
vertex vec4 uStage.xy >"$(name 6 vert)"
cat >"$(name 2 frag)" <<'EOF'
uniform sampler2D uLake;
uniform sampler2D uAtlas;
uniform float uTime;
uniform vec4 uMaterial;
flat in vec4 vColor;
out vec4 oColor;
void main() {
    float used = texture(uLake, vec2(0.0)).a + texture(uAtlas, vec2(0.0)).a + uTime + uMaterial.x;
    oColor = vColor * min(used, 1.0);
}
EOF

check_stage_capture() {
    # shellcheck disable=SC2046,SC2086
    cc $flags -DGL_SILENCE_DEPRECATION -DSDL_GL_GetCurrentContext=probe_context -I"$desktop" \
        "$root/tests/native-stage-gl.c" "$desktop/game.c" "$desktop/frame.c" "$desktop/draw.c" "$desktop/io.c" \
        -o "$dir/native-stage-gl" $(pkg-config --cflags --libs sdl3) -framework OpenGL "$@"
    (cd "$dir" && ./native-stage-gl)
}
check_stage_capture
if pkg-config --exists libpng16; then
    # shellcheck disable=SC2046
    check_stage_capture -DREND_LIBPNG $(pkg-config --cflags --libs libpng16)
fi
