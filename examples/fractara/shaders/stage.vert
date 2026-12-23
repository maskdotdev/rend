// Fractara stage, vertex half. Each host prepends its own language header.
//
// One instance is one twelve-word draw packet, expanded to a 4-vertex strip.
// Everything stays in logical stage pixels, top left origin, y down, until the
// last line. The game picks the stage size, so wide and tall share this file.

uniform sampler2D uLake;
uniform vec2 uStage;  // logical width, height

in uvec4 aRect;   // kind, x + 4096, y + 4096, width
in uvec4 aSource; // height, atlas x, atlas y, atlas width
in uvec4 aStyle;  // atlas height, 0xRRGGBBAA, effect, extra

out vec2 vLocal;         // 0..1 across the drawn quad
out vec2 vTexel;         // atlas position in texels
flat out int vKind;
flat out ivec4 vRegion;  // first and last atlas texel the sprite may read
flat out vec4 vColor;    // straight alpha
flat out vec2 vRadius;   // half the quad, logical pixels
flat out vec2 vEffect;   // effect, extra as 0..1

const uint SPRITE = 1u;
const uint BACKDROP = 2u;
const uint STUN_OUTLINE = 1000u;  // reserved for the stunned Phase Skitterer
const int STUNNED = 6;            // private kind, never on the wire
const float SPILL = 24.0;         // extra texels per side for sparks to fly into

void main() {
    // Strip order: top left, top right, bottom left, bottom right.
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    vec2 size = vec2(aRect.w, aSource.x);
    uvec2 region = uvec2(aSource.w, aStyle.x);
    uint rgba = aStyle.y;

    vLocal = corner;
    vKind = int(aRect.x);
    // The body keeps its place and size. Only the drawn quad grows around it.
    if (aRect.x == SPRITE && aStyle.w == STUN_OUTLINE) {
        vKind = STUNNED;
        corner += (corner * 2.0 - 1.0) * SPILL / vec2(region);
    }

    vTexel = vec2(aSource.yz) + corner * vec2(region);
    // Compute the centre crop once per corner. Portrait and wide share the map.
    if (aRect.x == BACKDROP) {
        vec2 mapSize = vec2(textureSize(uLake, 0));
        float crop = (size.x * mapSize.y) / (size.y * mapSize.x);
        vec2 span = min(vec2(crop, 1.0 / crop), vec2(1.0));
        vTexel = (corner - 0.5) * span + 0.5;
    }
    vRegion = ivec4(ivec2(aSource.yz), ivec2(aSource.yz + region) - 1);
    vColor = vec4(uvec4(rgba >> 24u, rgba >> 16u, rgba >> 8u, rgba) & 255u) / 255.0;
    vRadius = size * 0.5;
    vEffect = vec2(aStyle.zw) / 1000.0;

    vec2 stage = vec2(ivec2(aRect.yz) - 4096) + corner * size;
    gl_Position = vec4(stage.x / uStage.x * 2.0 - 1.0, 1.0 - stage.y / uStage.y * 2.0, 0.0, 1.0);
}
