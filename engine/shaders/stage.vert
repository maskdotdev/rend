// Rend stage, vertex half. Each host prepends its own language header.
//
// One instance is one twelve-word draw packet, expanded to a 4-vertex strip.
// Coordinates stay in logical stage pixels, top left origin, y down.
// The standalone stage is 960 x 540. A session can supply another size.
#ifdef REND_SIZED_STAGE
uniform vec2 uStage;
#endif

in uvec4 aRect;   // kind, x + 4096, y + 4096, width
in uvec4 aSource; // height, atlas x, atlas y, atlas width
in uvec4 aStyle;  // atlas height, 0xRRGGBBAA, effect, extra

out vec2 vLocal;         // 0..1 across the quad
out vec2 vTexel;         // atlas position in texels
flat out int vKind;
flat out ivec4 vRegion;  // first and last atlas texel the sprite may read
flat out vec4 vColor;    // straight alpha
flat out vec2 vRadius;   // half the quad, logical pixels
flat out vec2 vEffect;   // effect, extra as 0..1

void main() {
    // Strip order: top left, top right, bottom left, bottom right.
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    vec2 size = vec2(aRect.w, aSource.x);
    uvec2 region = uvec2(aSource.w, aStyle.x);
    uint rgba = aStyle.y;

    vLocal = corner;
    vTexel = vec2(aSource.yz) + corner * vec2(region);
    vKind = int(aRect.x);
    vRegion = ivec4(ivec2(aSource.yz), ivec2(aSource.yz + region) - 1);
    vColor = vec4(uvec4(rgba >> 24u, rgba >> 16u, rgba >> 8u, rgba) & 255u) / 255.0;
    vRadius = size * 0.5;
    vEffect = vec2(aStyle.zw) / 1000.0;

    vec2 stage = vec2(ivec2(aRect.yz) - 4096) + corner * size;
#ifdef REND_SIZED_STAGE
    vec2 at = stage / uStage;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
#else
    gl_Position = vec4(stage.x / 480.0 - 1.0, 1.0 - stage.y / 270.0, 0.0, 1.0);
#endif
}
