// Rend stage, fragment half. Each host prepends its own language header.
//
// Straight alpha out, no colour space conversion, no derivatives. uTime is the
// only clock, so a paused tick always draws the same picture.

uniform sampler2D uLake;
uniform sampler2D uAtlas;
uniform float uTime;     // tick / 60
uniform vec4 uMaterial;  // water, glow, exposure, hue in radians

in vec2 vLocal;
in vec2 vTexel;
flat in int vKind;
flat in ivec4 vRegion;
flat in vec4 vColor;
flat in vec2 vRadius;
flat in vec2 vEffect;

out vec4 oColor;

const int SOLID = 0;
const int SPRITE = 1;
const int LAKE = 2;
const int GLOW = 3;
const int RING = 4;

const vec3 OUTLINE = vec3(1.0, 0.90, 0.48);  // stun: pale gold, clear of teal and coral
const vec3 GLINT = vec3(0.62, 0.78, 1.0);    // moonlight on a wave crest

const float WATERLINE = 0.58;
const vec2 CELLS = vec2(480.0, 270.0);       // water moves in 2 x 2 logical pixel blocks

// ---- Atlas ----

// Texels outside the sprite's region count as empty, never as a neighbour.
float coverage(ivec2 texel) {
    if (any(lessThan(texel, vRegion.xy)) || any(greaterThan(texel, vRegion.zw))) return 0.0;
    return texelFetch(uAtlas, texel, 0).a;
}

vec4 sprite() {
    ivec2 at = clamp(ivec2(floor(vTexel)), vRegion.xy, vRegion.zw);
    vec4 color = texelFetch(uAtlas, at, 0) * vColor;
    color.rgb = mix(color.rgb, vec3(1.0), vEffect.x);

    // Two-texel outline behind the art. Needs transparent padding in the region.
    float strength = vEffect.y * vColor.a;
    if (strength > 0.0 && color.a < vColor.a) {
        float near = max(
            max(max(coverage(at + ivec2(-2, 0)), coverage(at + ivec2(2, 0))),
                max(coverage(at + ivec2(0, -2)), coverage(at + ivec2(0, 2)))),
            max(max(coverage(at + ivec2(-1, -1)), coverage(at + ivec2(1, -1))),
                max(coverage(at + ivec2(-1, 1)), coverage(at + ivec2(1, 1)))));
        float behind = near * strength * (1.0 - color.a);
        float alpha = color.a + behind;
        if (alpha > 0.0) color = vec4((color.rgb * color.a + OUTLINE * behind) / alpha, alpha);
    }
    return color;
}

// ---- Shapes ----

vec4 glow() {
    // Reaches zero with zero slope at the rim, so the quad never shows.
    vec2 p = vLocal * 2.0 - 1.0;
    float falloff = max(1.0 - dot(p, p), 0.0);
    return vec4(vColor.rgb, vColor.a * falloff * falloff * falloff * uMaterial.y);
}

// Ellipse outline with a one logical pixel feather. Thickness 1 fills it.
vec4 ring(float thickness) {
    vec2 p = vLocal * 2.0 - 1.0 + 1e-4;  // keeps the exact centre off 0 / 0
    float radius = length(p);
    float pixels = radius / length(p / vRadius);  // unit radius to logical pixels
    float feather = min(thickness * min(vRadius.x, vRadius.y), 1.0);
    float outer = (1.0 - radius) * pixels;
    float inner = (radius - 1.0 + thickness) * pixels + feather;
    return vec4(vColor.rgb, vColor.a * clamp(min(outer, inner), 0.0, 1.0));
}

// ---- Lake ----

vec3 water(vec2 uv, float amount) {
    vec2 cell = floor(uv * CELLS);
    vec2 at = (cell + 0.5) / CELLS;
    float depth = max(at.y - WATERLINE, 0.0) / (1.0 - WATERLINE);

    // Open water only. The painted banks close in along a diagonal from each
    // lower corner. Fading there keeps rocks, reeds and lilies still.
    float bank = 0.62 + 0.95 * min(at.x, 1.0 - at.x);
    float open = amount * smoothstep(0.0, 0.12, depth) * smoothstep(0.0, 0.07, bank - at.y);
    if (open <= 0.0) return textureLod(uLake, uv, 0.0).rgb;

    // Two slow swells roll toward the viewer, packed tighter near the horizon.
    float far = 1.0 / (depth + 0.35);
    float swell = sin(far * 16.0 + at.x * 5.0 + uTime * 1.1);
    float ripple = sin(depth * 40.0 - far * 9.0 - at.x * 9.0 - uTime * 0.8);
    vec2 shift = vec2((swell * 0.6 + ripple * 0.4) * (1.2 + 2.2 * depth), ripple * 0.7);
    vec2 from = uv + shift * open / vec2(960.0, 540.0);
    vec3 color = textureLod(uLake, vec2(from.x, max(from.y, WATERLINE)), 0.0).rgb;

    // Lantern and sunset reflections breathe with the same swell.
    float light = smoothstep(0.35, 0.85, max(color.r, max(color.g, color.b)));
    float shimmer = light * 0.22 * swell * ripple;

    // Rare glints: short dashes on a coarse grid. Each has its own phase and is
    // dark for most of its nine second cycle. Integer hash, same on every GPU.
    uvec2 slot = uvec2(cell) / uvec2(12u, 2u);
    uint hash = (slot.x * 1597334677u) ^ (slot.y * 3812015801u);
    hash = (hash ^ (hash >> 15u)) * 2246822519u;
    hash ^= hash >> 13u;
    float glint = 0.0;
    if ((hash & 63u) == 0u && (uint(cell.y) & 1u) == 0u) {
        float reach = 2.0 + float((hash >> 6u) & 3u);
        float along = abs(float(uint(cell.x) % 12u) - 5.5);
        float pulse = max(sin(uTime * 0.7 + float(hash >> 16u) * 6.2831853 / 65536.0), 0.0);
        pulse *= pulse;
        pulse *= pulse;
        glint = pulse * pulse * 0.45 * clamp(reach - along, 0.0, 1.0);
    }

    float sparkle = open * uMaterial.y;
    return color * (1.0 + shimmer * sparkle) + GLINT * (glint * sparkle);
}

vec4 lake() {
    vec3 color;
    if (vLocal.y > WATERLINE && uMaterial.x > 0.0) color = water(vLocal, uMaterial.x);
    else color = textureLod(uLake, vLocal, 0.0).rgb;

    // Rotate about the grey axis: hue turns, neutrals hold.
    if (uMaterial.w != 0.0) {
        float c = cos(uMaterial.w);
        vec3 axis = vec3(0.57735027);
        color = color * c + cross(axis, color) * sin(uMaterial.w)
            + axis * dot(axis, color) * (1.0 - c);
    }
    return vec4(color * uMaterial.z, 1.0);
}

void main() {
    if (vKind == SPRITE) oColor = sprite();
    else if (vKind == LAKE) oColor = lake();
    else if (vKind == SOLID) oColor = vColor;
    else if (vKind == GLOW) oColor = glow();
    else oColor = ring(vKind == RING ? vEffect.x : 1.0);
}
