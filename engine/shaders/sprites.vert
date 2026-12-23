// Rend sprites, vertex half. Each host prepends its own language header.
//
// The small pair for games that draw only solid rectangles (kind 0) and atlas
// sprites (kind 1). Packets are the same as in stage.vert.

in uvec4 aRect;   // kind, x + 4096, y + 4096, width
in uvec4 aSource; // height, atlas x, atlas y, atlas width
in uvec4 aStyle;  // atlas height, 0xRRGGBBAA, two unused zeros

uniform vec2 uStage; // logical pixels, top left origin, y down

out vec2 vTexel;         // atlas position in texels
flat out int vKind;
flat out ivec4 vRegion;  // first and last atlas texel the sprite may read
flat out vec4 vColor;    // straight alpha

void main() {
    // Strip order: top left, top right, bottom left, bottom right.
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    vec2 size = vec2(aRect.w, aSource.x);
    uvec2 region = uvec2(aSource.w, aStyle.x);
    uint rgba = aStyle.y;

    vTexel = vec2(aSource.yz) + corner * vec2(region);
    vKind = int(aRect.x);
    vRegion = ivec4(ivec2(aSource.yz), ivec2(aSource.yz + region) - 1);
    vColor = vec4(uvec4(rgba >> 24u, rgba >> 16u, rgba >> 8u, rgba) & 255u) / 255.0;

    vec2 at = (vec2(ivec2(aRect.yz) - 4096) + corner * size) / uStage;
    gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}
