// Draws rend.Canvas, fragment half. Each host prepends its own language header.
//
// Colors leave premultiplied, so one blend mode serves both covering and adding, where alpha is 0. Only a game's own
// material may depend on time or on neighboring pixels.
uniform sampler2D uAtlas; // premultiplied, with smaller copies
uniform sampler2D uBack;
// @PIECES@ uniform highp sampler2DArray uPieces; // painted while the game runs, one level
// @LIBRARY@ uniform highp sampler2D uLibrary; // pictures that a game shows by name, with smaller copies
// @BESIDE@ #define REND_BESIDE 1
// @BESIDE@ uniform highp sampler2DArray uBeside;
// @PAGES@ flat in uint vPage;
// @PAGE@ uniform sampler2D uPage@N@;
uniform float uTime; // the clock of the scene in seconds
// @REPEATS@ uniform highp sampler2DArray uRepeats; // presentation.repeats, plain numbers that go on in every direction
// @REPEATS@ vec4 repeated(int which, vec2 at, float level) { return textureLod(uRepeats, vec3(at, float(which)), level); }

// @VALUES@ flat in uvec4 vValues;
// @VALUES@ flat in uvec4 vMore;
// @VALUES@ in vec2 vSpot;
// @VALUES@ // One of the eight numbers that the game gave this picture with Canvas.value.
// @VALUES@ uint value(int which) { uvec4 row = which < 4 ? vValues : vMore; return row[which & 3]; }
// @VALUES@ // Where the middle of this pixel lies on the stage, in stage pixels from its top left corner.
// @VALUES@ vec2 spot() { return vSpot; }
// @CLIPS@ in vec4 vEdges;
#ifdef REND_SUBPIXEL_4
flat in float vMargin;
#endif
in vec4 vAt;
flat in uvec4 vQuad;
flat in vec3 vSize;
flat in vec2 vSheet;

out vec4 oColor;

const uint ADD = 1u << 28u, FINE = 1u << 29u;
const vec3 OUTLINE = vec3(1.0, 0.90, 0.48);

vec2 halves(uint both) { return vec2(uvec2(both, both >> 16u) & 65535u); }
// @PIECES@ // Where a painted piece lies. The host has put the layer into the lower half of `from`, and above it how often the
// @PIECES@ // sides of what is there are halved. `place` and `vSheet` count in texels of the whole piece all the same.
// @PIECES@ vec3 painted(vec2 place) {
// @PIECES@     vec2 part = halves(vQuad.y), rim = min(vec2(0.5 * float(1u << (vQuad.x >> 16u & 15u))), 0.5 * part);
// @PIECES@     return vec3(clamp(place, rim, part - rim) / vSheet, float(vQuad.x & 65535u));
// @PIECES@ }
// @BESIDE@ // What a painter left beside the color of this place, from 0 to 1. It is 1 for anything else.
// @BESIDE@ float beside(vec2 place) {
// @BESIDE@     if (vPage != 14u || (vQuad.x >> 24u & 1u) == 0u) return 1.0;
// @BESIDE@     return textureLod(uBeside, painted(place), 0.0).r;
// @BESIDE@ }

// Never reads what lies outside the source, also not through a smaller copy, whose texels are larger. A level hardly
// above a whole one counts as that, or rounding would decide.
vec4 atlas(vec2 place, float level) {
    // @PIECES@ if (vPage == 14u) return textureLod(uPieces, painted(place), 0.0);
    // @LIBRARY@ float halved = float(vPage >> 10u); // see quads.vert, and 0 on any other page
    // @LIBRARY@ level = max(level, halved);
    vec2 from = halves(vQuad.x), part = halves(vQuad.y), rim = min(vec2(0.5 * exp2(ceil(level - 0.0009765625))), 0.5 * part);
    place = clamp(place, from + rim, from + part - rim);
    // @LIBRARY@ if ((vPage & 15u) == 15u) return textureLod(uLibrary, (place + vec2((uvec2(vPage >> 4u, vPage >> 7u) & 7u) << (11u + (vPage >> 10u)))) / vSheet, level - halved);
    // @PICK@ return textureLod(uPage@N@, place / vSheet, level);
    return textureLod(uAtlas, place / vSheet, level);
}

// How much of the sprite is near this place, for its outline. What lies outside is empty. A game without outlines leaves
// these lines out, as a card keeps room for all eight reads in every sprite and letter.
// @OUTLINES@ float near(vec2 place) {
// @OUTLINES@     vec2 from = halves(vQuad.x);
// @OUTLINES@     if (any(lessThan(place, from)) || any(greaterThan(place, from + halves(vQuad.y)))) return 0.0;
// @OUTLINES@     return atlas(place, 0.0).a;
// @OUTLINES@ }

vec4 sprite(vec4 tint, float flash, float outline) {
    vec2 place = vAt.zw;
    if ((vQuad.w & FINE) == 0u) {
        // Pixel art. The border between two texels is one pixel of the screen wide, at any size.
        vec2 wide = max(2.0 * vSize.xy / halves(vQuad.y), 1.0), seam = floor(place + 0.5);
        place = seam + clamp((place - seam) * wide, -0.5, 0.5);
    }
    vec4 color = atlas(place, vSize.z) * tint;
    color.rgb = mix(color.rgb, vec3(color.a), flash);
    // @FULL@
    // @OUTLINES@ if (outline > 0.0) {
    // @OUTLINES@     const vec2 taps[8] = vec2[8](vec2(-2, 0), vec2(2, 0), vec2(0, -2), vec2(0, 2),
    // @OUTLINES@         vec2(-1, -1), vec2(1, -1), vec2(-1, 1), vec2(1, 1));
    // @OUTLINES@     float around = 0.0;
    // @OUTLINES@     for (int i = 0; i < 8; i++) around = max(around, near(place + taps[i]));
    // @OUTLINES@     color += vec4(OUTLINE, 1.0) * (around * outline * tint.a * (1.0 - color.a));
    // @OUTLINES@ }
    // @END_FULL@
    return color;
}

// The part of a pixel that lies within `extent` of the middle, along one side.
float covered(float at, float extent) { return clamp(min(at + 0.5, extent) - max(at - 0.5, -extent), 0.0, 1.0); }

// The part of a pixel that lies in an ellipse, no deeper than `thick` times its smaller half.
float curved(float thick) {
    vec2 unit = vAt.xy / vSize.xy;
    float radius = length(unit), slope = length(unit / vSize.xy), least = min(vSize.x, vSize.y);
    float depth = radius < 0.001 ? least : (1.0 - radius) * radius / slope;
    float cover = clamp(min(depth + 0.5, thick * least) - max(depth - 0.5, 0.0), 0.0, 1.0);
    // What is smaller than a pixel fills only that much of it.
    vec2 fill = min(2.0 * vSize.xy, 1.0);
    return cover * fill.x * fill.y;
}

// @ROUND@ // The part of a pixel that lies in a box with round corners, no deeper than its frame is thick.
// @ROUND@ float rounded() {
// @ROUND@     vec2 bend = abs(vAt.xy) - vSize.xy + vSheet.x;
// @ROUND@     float depth = vSheet.x - length(max(bend, 0.0)) - min(max(bend.x, bend.y), 0.0);
// @ROUND@     float cover = clamp(min(depth + 0.5, vSheet.y > 0.0 ? vSheet.y : 1e6) - max(depth - 0.5, 0.0), 0.0, 1.0);
// @ROUND@     vec2 fill = min(2.0 * vSize.xy, 1.0);
// @ROUND@     return cover * fill.x * fill.y;
// @ROUND@ }
// How much of a pixel a letter covers. Its source holds the distance to the nearest edge as alpha, 0.5 on the edge and
// 8 texels from 0 to 1. The size on the screen says how much of that is one pixel.
float letter(float weight, float blur) {
    vec2 grown = 2.0 * vSize.xy / halves(vQuad.y);
    float soft = min(max(0.125 / min(grown.x, grown.y), blur), 1.0);
    // Far outside is always empty and far inside always full, however bold or thin.
    float edge = clamp(1.0 - weight, 0.5 * soft, 1.0 - 0.5 * soft);
    // @FONTS@ if (vPage >= @N@u) return clamp((atlas(vAt.zw, 0.0).r - edge) / soft + 0.5, 0.0, 1.0);
    return clamp((atlas(vAt.zw, 0.0).a - edge) / soft + 0.5, 0.0, 1.0);
}

#ifdef REND_MATERIAL
// In the game's own file. `which` is the number and `data` the word from Canvas.material, and `uv` runs from 0 to 1
// over the area. Returns a premultiplied color. A quad with a source reads it with atlas(vAt.zw, vSize.z).
vec4 material(int which, vec2 uv, uint data, vec2 effects);
#endif

void main() {
    // @CLIPS@ if (any(lessThan(vEdges, vec4(0.0)))) discard;
#ifdef REND_SUBPIXEL_4
    if (vMargin >= 0.0 && any(greaterThan(abs(vAt.xy), vSize.xy + vMargin))) discard;
#endif
    uint rgba = vQuad.z, kind = vQuad.w >> 20u & 255u;
    vec4 color = vec4(uvec4(rgba >> 24u, rgba >> 16u, rgba >> 8u, rgba) & 255u) / 255.0;
    color.rgb *= color.a;
    float effect = float(vQuad.w & 1023u) / 1000.0, extra = float(vQuad.w >> 10u & 1023u) / 1000.0;
#ifdef REND_MATERIAL
#ifndef REND_ONLY_MATERIAL
    if (kind >= 128u)
#endif
    {
        oColor = material(int(kind) - 128, vAt.xy / (2.0 * vSize.xy) + 0.5, rgba, vec2(effect, extra));
        return;
    }
#endif
    if (kind == 1u) oColor = sprite(color, effect, extra);
    else if (kind == 0u) oColor = (vQuad.w & FINE) == 0u ? color : color * (covered(vAt.x, vSize.x) * covered(vAt.y, vSize.y));
    // @FULL@
    else if (kind == 2u) oColor = textureLod(uBack, vAt.xy / (2.0 * vSize.xy) + 0.5, 0.0) * color;
    else if (kind == 3u) {
        float fall = max(1.0 - dot(vAt.zw, vAt.zw), 0.0);
        oColor = color * (fall * fall * fall);
    } else if (kind == 6u) oColor = color * letter(effect, extra);
    // @ROUND@ else if (kind == 7u) oColor = color * rounded();
    else oColor = color * curved(kind == 4u ? effect : 1e6);
    // @END_FULL@
    if ((vQuad.w & ADD) != 0u) oColor.a = 0.0;
}
