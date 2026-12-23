// Fractara stage, fragment half. Each host prepends its own language header.
//
// Straight alpha out, no colour space conversion, no derivatives. uTime is the
// only clock, so a paused tick always draws the same picture.

uniform sampler2D uLake;   // the illustrated map, any size, opaque
uniform sampler2D uAtlas;
uniform float uTime;       // tick / 60
uniform vec4 uMaterial;    // map ambience ("water" in material.json), glow, exposure, hue in radians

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
const int BACKDROP = 2;
const int GLOW = 3;
const int RING = 4;
const int STUNNED = 6;  // stage.vert turns a sprite with outline 1000 into this

const float TAU = 6.2831853;

const vec3 OUTLINE = vec3(1.0, 0.90, 0.48);  // ordinary selection outline

// Stun palette. Amber sits against the purple body, violet burns outside it.
const vec3 AMBER = vec3(1.0, 0.50, 0.08);
const vec3 MOLTEN = vec3(1.0, 0.88, 0.52);
const vec3 VIOLET = vec3(0.56, 0.20, 1.0);
const vec3 ELECTRIC = vec3(0.88, 0.76, 1.0);

const int HALO_TAPS = 16;
const float HALO_REACH = 15.0;                        // texels
const mat2 GOLDEN = mat2(-0.73736888, 0.67549029,     // turn by the golden angle
                         -0.67549029, -0.73736888);
const float SPARK_SECTORS = 14.0;
const float EMBER_CELL = 15.0;                        // texels

const vec3 NAVY = vec3(0.020, 0.035, 0.095);
const vec3 MOONLIGHT = vec3(0.86, 0.97, 1.16);
const vec3 FIREFLY = vec3(0.62, 1.0, 0.80);
const float FIREFLY_CELL = 56.0;                      // logical pixels

// ---- Noise. Integer hashes, the same on every GPU. ----

uint scramble(ivec2 cell) {
    uvec2 at = uvec2(cell);
    uint hash = (at.x * 1597334677u) ^ (at.y * 3812015801u);
    hash = (hash ^ (hash >> 15u)) * 2246822519u;
    return hash ^ (hash >> 13u);
}

// Independent 0..1 values from different bits of one hash.
float low(uint hash) { return float(hash & 1023u) / 1023.0; }
float mid(uint hash) { return float((hash >> 10u) & 1023u) / 1023.0; }
float high(uint hash) { return float(hash >> 20u) / 4095.0; }

float ripple(vec2 at) {
    vec2 base = floor(at);
    vec2 blend = at - base;
    blend *= blend * (3.0 - 2.0 * blend);
    ivec2 cell = ivec2(base);
    return mix(mix(low(scramble(cell)), low(scramble(cell + ivec2(1, 0))), blend.x),
               mix(low(scramble(cell + ivec2(0, 1))), low(scramble(cell + ivec2(1, 1))), blend.x), blend.y);
}

// ---- Textures ----

// Bilinear by hand, because hosts bind NEAREST. Weighting by alpha keeps hidden
// colours out of soft edges, and the clamp keeps neighbours out of the sprite.
// At one texel per pixel this returns the texel itself, so small UI stays crisp.
vec4 smoothTexel(sampler2D image, vec2 at, ivec2 first, ivec2 last) {
    vec2 base = floor(at - 0.5);
    vec2 blend = at - 0.5 - base;
    ivec2 a = clamp(ivec2(base), first, last);
    ivec2 b = clamp(ivec2(base) + 1, first, last);
    vec4 c00 = texelFetch(image, a, 0);
    vec4 c10 = texelFetch(image, ivec2(b.x, a.y), 0);
    vec4 c01 = texelFetch(image, ivec2(a.x, b.y), 0);
    vec4 c11 = texelFetch(image, b, 0);
    vec4 share = vec4((1.0 - blend.x) * (1.0 - blend.y), blend.x * (1.0 - blend.y),
                      (1.0 - blend.x) * blend.y, blend.x * blend.y) * vec4(c00.a, c10.a, c01.a, c11.a);
    float alpha = share.x + share.y + share.z + share.w;
    if (alpha <= 0.0) return vec4(0.0);
    return vec4((c00.rgb * share.x + c10.rgb * share.y + c01.rgb * share.z + c11.rgb * share.w) / alpha, alpha);
}

bool outside(ivec2 texel) {
    return any(lessThan(texel, vRegion.xy)) || any(greaterThan(texel, vRegion.zw));
}

// Texels outside the sprite's region count as empty, never as a neighbour.
float coverage(ivec2 texel) {
    return outside(texel) ? 0.0 : texelFetch(uAtlas, texel, 0).a;
}

vec4 tintedSprite() {
    vec4 color = smoothTexel(uAtlas, vTexel, vRegion.xy, vRegion.zw) * vColor;
    color.rgb = mix(color.rgb, vec3(1.0), vEffect.x);
    return color;
}

vec4 sprite() {
    vec4 color = tintedSprite();

    // Two-texel outline behind the art. Needs transparent padding in the region.
    float strength = vEffect.y * vColor.a;
    if (strength > 0.0 && color.a < vColor.a) {
        ivec2 at = clamp(ivec2(floor(vTexel)), vRegion.xy, vRegion.zw);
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

// ---- Stun ----

// Blurred silhouette from one spiral of taps: 0 far away, about 0.5 on the
// edge, 1 deep inside. Glow and arcs follow its contours, so they hug the art.
float silhouette() {
    vec2 arm = vec2(HALO_REACH, 0.0);
    float sum = 0.0;
    float total = 0.0;
    for (int i = 0; i < HALO_TAPS; i++) {
        float reach = sqrt((float(i) + 0.5) / float(HALO_TAPS));
        float weight = 1.2 - reach;
        sum += coverage(ivec2(floor(vTexel + arm * reach))) * weight;
        total += weight;
        arm = GOLDEN * arm;
    }
    return sum / total;
}

// A bolt is one silhouette contour, bent by noise and lit in travelling stretches.
// Returns the soft sheath and the hot core. Levels up to 0.6 never reach the deep interior.
vec2 bolt(float body, float level, float drift) {
    float bend = ripple(vTexel * 0.10 + vec2(0.0, drift * 2.6))
        + 0.5 * ripple(vTexel * 0.29 + vec2(drift * 5.0, 0.0)) - 0.75;
    float gap = abs(body - level - bend * 0.32);
    float surge = smoothstep(0.38, 0.62, ripple(vTexel * 0.045 + vec2(drift * 1.7, -drift * 1.1)));
    surge *= smoothstep(0.0, 0.08, body);  // nothing to follow in empty space
    return surge * vec2(1.0 - smoothstep(0.02, 0.13, gap), 1.0 - smoothstep(0.012, 0.05, gap));
}

// Short streaks thrown outward, one per sector, each at a new angle every time.
float sparks() {
    vec2 center = vec2(vRegion.xy + vRegion.zw + 1) * 0.5;
    vec2 from = vTexel - center + 1e-3;  // keeps atan defined at the centre
    float extent = float(max(vRegion.z - vRegion.x, vRegion.w - vRegion.y)) * 0.5;
    float turn = (atan(from.y, from.x) / TAU + 0.5) * SPARK_SECTORS;
    float sector = min(floor(turn), SPARK_SECTORS - 1.0);
    uint own = scramble(ivec2(int(sector), 71));
    float clock = uTime * (0.9 + 0.8 * low(own)) + high(own);
    float age = fract(clock);
    uint toss = scramble(ivec2(int(sector), int(floor(clock))));

    float radius = length(from);
    float across = (turn - sector - 0.3 - 0.4 * mid(toss)) / SPARK_SECTORS * TAU * radius;
    float thrown = 1.0 - (1.0 - age) * (1.0 - age);  // fast, then slowing
    float along = radius - extent * (0.55 + 0.75 * thrown);
    float streak = length(vec2(across, along / 4.0));
    return (1.0 - smoothstep(0.5, 1.7, streak)) * (1.0 - age * age) * step(0.3, low(toss));
}

// Slow glowing flecks rising around the body.
float embers() {
    vec2 grid = vec2(vTexel.x, vTexel.y + uTime * 24.0) / EMBER_CELL;
    vec2 cell = floor(grid);
    uint seed = scramble(ivec2(cell));
    float phase = mid(seed) * TAU;
    vec2 home = 0.5 + 0.28 * vec2(sin(uTime * 2.3 + phase), cos(phase * 3.0));
    float away = length(grid - cell - home) * EMBER_CELL;
    float life = max(sin(uTime * 3.1 + phase), 0.0);
    return (1.0 - smoothstep(0.6, 1.9, away)) * life * step(0.45, low(seed));
}

// Premultiplied "over", one emissive layer at a time.
vec4 lay(vec4 under, vec3 color, float alpha) {
    return vec4(color * alpha, alpha) + under * (1.0 - alpha);
}

vec4 stunned() {
    vec4 art = outside(ivec2(floor(vTexel))) ? vec4(0.0) : tintedSprite();
    float body = silhouette();
    vec2 violet = bolt(body, 0.27, uTime);
    vec2 amber = bolt(body, 0.42, 37.0 - uTime * 0.8);
    float breath = 0.88 + 0.12 * sin(uTime * 4.0);
    float gain = min(uMaterial.y, 1.6);

    // Everything fades out before the edge of the grown quad.
    vec2 border = min(vLocal, 1.0 - vLocal);
    float inFrame = smoothstep(0.0, 0.05, min(border.x, border.y));

    // Behind the creature: violet haze, molten rim, flecks and streaks.
    float haze = smoothstep(0.0, 0.42, body);
    float rim = smoothstep(0.20, 0.48, body);
    vec4 color = vec4(0.0);
    color = lay(color, VIOLET, min(haze * 0.50 * breath * gain, 1.0));
    color = lay(color, mix(AMBER, MOLTEN, rim * rim * 0.55), min(rim * 0.90 * breath * gain, 1.0));
    color = lay(color, AMBER, embers() * smoothstep(0.0, 0.12, body));
    color = lay(color, MOLTEN, sparks());

    // The creature itself, then a thin inner light that leaves its middle alone.
    color = vec4(art.rgb * art.a, art.a) + color * (1.0 - art.a);
    float lit = art.a * (1.0 - smoothstep(0.50, 0.74, body));
    color.rgb += AMBER * lit * 0.38 * breath * (1.0 - color.rgb);

    // Bolts run over the edge in front, thinner where they cross the art.
    float front = 1.0 - 0.35 * art.a;
    color = lay(color, VIOLET, violet.x * 0.60 * front);
    color = lay(color, AMBER, amber.x * 0.55 * front);
    color = lay(color, ELECTRIC, violet.y * 0.95 * front);
    color = lay(color, MOLTEN, amber.y * 0.95 * front);

    if (color.a <= 0.0) return vec4(0.0);
    return vec4(color.rgb / color.a, color.a * mix(inFrame, 1.0, art.a) * vColor.a);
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

// ---- Map ----

// Fills the quad from the middle of the art and crops whatever does not fit.
vec3 mapArt() {
    ivec2 size = textureSize(uLake, 0);
    float crop = (vRadius.x * float(size.y)) / (vRadius.y * float(size.x));
    vec2 span = vec2(min(crop, 1.0), min(1.0 / crop, 1.0));
    vec2 uv = (vLocal - 0.5) * span + 0.5;
    return smoothTexel(uLake, uv * vec2(size), ivec2(0), size - 1).rgb;
}

// Sparse fireflies on a coarse grid. Each is dark for most of its cycle.
float fireflies(vec2 at) {
    vec2 grid = at / FIREFLY_CELL;
    vec2 cell = floor(grid);
    uint seed = scramble(ivec2(cell));
    if (low(seed) > 0.28) return 0.0;
    float phase = mid(seed) * TAU;
    vec2 home = 0.5 + 0.26 * vec2(sin(uTime * 0.37 + phase), cos(uTime * 0.29 + phase * 2.0));
    float away = length(grid - cell - home) * FIREFLY_CELL;
    float pulse = max(sin(uTime * 0.8 + high(seed) * TAU), 0.0);
    float halo = max(1.0 - away / 9.0, 0.0);
    return pulse * pulse * (halo * halo * halo * 0.40 + 0.75 * (1.0 - smoothstep(0.6, 1.6, away)));
}

vec4 backdrop() {
    vec3 color = mapArt();
    vec2 at = vLocal * vRadius * 2.0;  // logical pixels, so motion matches in both layouts

    // Broad pools of moonlight wander, and painted lights breathe a little.
    float pool = sin(at.x * 0.011 + uTime * 0.21) * sin(at.y * 0.013 - uTime * 0.17)
        + 0.5 * sin((at.x + at.y) * 0.007 + uTime * 0.13);
    color *= mix(vec3(1.0), MOONLIGHT, 0.30 * uMaterial.x * smoothstep(-0.2, 1.2, pool)) * (1.0 + 0.05 * uMaterial.x * pool);
    float bright = smoothstep(0.50, 0.90, max(color.r, max(color.g, color.b)));
    color *= 1.0 + 0.14 * uMaterial.x * bright * sin(uTime * 1.3 + at.x * 0.031 + at.y * 0.023);
    color += FIREFLY * fireflies(at) * uMaterial.x * uMaterial.y;

    // Navy closes in at the edges, whatever part of the art is showing.
    vec2 edge = vLocal * 2.0 - 1.0;
    edge *= edge;
    color = mix(color, NAVY, 0.62 * smoothstep(0.55, 1.75, edge.x * edge.x + edge.y * edge.y));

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
    else if (vKind == BACKDROP) oColor = backdrop();
    else if (vKind == STUNNED) oColor = stunned();
    else if (vKind == SOLID) oColor = vColor;
    else if (vKind == GLOW) oColor = glow();
    else oColor = ring(vKind == RING ? vEffect.x : 1.0);
}
