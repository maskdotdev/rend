// The pond of Lantern as a mirror. The trees, the moon and the moth lie on moving water.
//
// scene.blood draws it once, over the strip below the shore, and says in `data` where everything is. Nothing here reads
// a picture or loops, so a pixel costs a few waves and one tree.

// The pond is one layer. The web player can submit the list in order.
#define REND_ORDERED 1
const vec2 POND = vec2(640.0, 50.0); // the size of the strip in pixels of the stage

const vec3 MIST = vec3(0.17, 0.42, 0.42);   // the water at the shore, where it mirrors the mist
const vec3 DEEP = vec3(0.035, 0.17, 0.23);  // and in front
const vec3 PINE = vec3(0.022, 0.095, 0.13);
const vec3 SHEEN = vec3(0.16, 0.34, 0.33);  // the back of a ripple
const vec3 MOON = vec3(0.80, 0.95, 0.84);
const vec3 LAMP = vec3(1.0, 0.72, 0.36);    // the light of the moth
const vec3 SILK = vec3(0.94, 0.80, 0.56);   // and its wings

// rend.roll, so that every tree stands below the one it mirrors.
uint pondRoll(uint seed, uint n) {
    uint h = seed ^ (n * 0x9e3779b9u + 0x6d2b79f5u);
    h = (h ^ (h >> 16u)) * 0x85ebca6bu;
    h = (h ^ (h >> 13u)) * 0xc2b2ae35u;
    h = (h ^ (h >> 16u)) + seed;
    h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
    return h ^ (h >> 14u);
}

// rend.below for a small limit.
float pondBelow(uint n, uint limit) { return float((pondRoll(73u, n) >> 16u) * limit >> 16u); }

// How much of a pixel the near row of trees covers, upside down. `p` is in pixels from the left end of the shore.
float pondTrees(vec2 p, float aside, float blur) {
    // The row has one tree every 112 pixels. Its boughs stay within its own piece, so no other tree can matter.
    float along = p.x - aside + 28.0, piece = floor(along / 112.0);
    uint n = uint(int(piece) + 1) * 2u;
    float tall = 0.7 * (60.0 + pondBelow(n + 1u, 41u));
    float away = abs(along - 28.0 - piece * 112.0 - pondBelow(n, 56u));
    // Five tiers, each wider towards the shore and cut back where the next begins.
    float tier = 5.0 * (1.0 - p.y / tall);
    float wide = tall * 0.05 * (0.75 * tier + 0.9 * fract(tier) + 0.1);
    return clamp((wide - away) / blur + 0.5, 0.0, 1.0) * step(0.0, tier);
}

// 1 in the middle, 0 from `wide` on, and smooth on both ends.
float pondFall(float away, float wide) {
    float unit = away / wide, fall = max(1.0 - unit * unit, 0.0);
    return fall * fall;
}

vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    // From the top bits: the clock, once around in 65536, the lights that are left and the place of the moth.
    float turn = float(data >> 16u) * 9.587379924285257e-5; // 2 pi / 65536
    float lights = float(data >> 14u & 3u) / 3.0;
    float moth = float(data & 16383u) / 16.0;
    vec2 p = uv * POND;
    float aside = 320.0 - moth;

    // Ripples lie closer together at the far shore. The clock goes around, so every wave has a whole number of turns.
    // At the shore the finest is still 4 pixels of the stage from crest to crest, so it does not flicker at 640 x 360.
    float row = 30.0 * log(1.0 + 0.06 * p.y);
    float slow = sin(0.24 * row + 0.031 * p.x - 3.0 * turn);
    float quick = sin(0.62 * row - 0.017 * p.x - 6.0 * turn + 1.4 * slow);
    float crest = sin(0.85 * row + 0.045 * p.x - 8.0 * turn + 2.2 * sin(0.052 * p.x + 2.0 * turn));
    vec2 seen = vec2(p.x + (slow + 0.8 * quick) * (0.7 + 0.075 * p.y), max(p.y + 1.2 * quick, 0.0));

    vec3 color = mix(MIST, DEEP, smoothstep(0.0, 38.0, seen.y));
    color = mix(color, PINE, 0.88 * pondTrees(seen, aside / 8.0, 1.2 + 0.05 * p.y));

    // The moon draws a path that widens towards the eye and breaks up into glints.
    float glint = smoothstep(-0.1, 0.9, crest), spread = 15.0 + 0.55 * p.y;
    float path = pondFall(seen.x - 466.0 - aside / 60.0, spread);
    color += MOON * (path * (0.16 + 0.62 * glint));

    // The moth lights the water below it. Its wings beat and bob as in the scene.
    float under = seen.x - moth;
    color += LAMP * (lights * pondFall(under, 34.0 + 1.1 * p.y) * (0.13 + 0.38 * glint));
    float wing = 21.6 + 5.2 * sin(28.0 * turn);
    vec2 silk = vec2((abs(under) - wing) / wing, (seen.y - 40.0 + 3.0 * sin(4.0 * turn)) / 8.0);
    color = mix(color, SILK, 0.5 * clamp(1.6 * (1.0 - dot(silk, silk)), 0.0, 1.0));

    // Thin bright backs all over the pond, brightest where the light comes in flat.
    color += SHEEN * (smoothstep(0.55, 1.0, crest) * (0.75 - 0.009 * p.y));
    color += MIST * (0.7 * pondFall(p.y, 5.0));
    return vec4(min(color, 1.0), 1.0);
}
