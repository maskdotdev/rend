// Rend sprites, fragment half. Each host prepends its own language header.
//
// Straight alpha out, no colour space conversion. A sprite pixel is exactly
// one atlas texel times the packet's colour, never a neighbour of its region.

uniform sampler2D uAtlas;

in vec2 vTexel;
flat in int vKind;
flat in ivec4 vRegion;
flat in vec4 vColor;

out vec4 oColor;

const int SPRITE = 1;

void main() {
    oColor = vColor;
    if (vKind == SPRITE) {
        ivec2 at = clamp(ivec2(floor(vTexel)), vRegion.xy, vRegion.zw);
        oColor *= texelFetch(uAtlas, at, 0);
    }
}
