// Moving water from above. src/coast.blood packs the word and docs/map.md has the rules.
//
// A piece has its color and, beside it, a value: 1 on land, and on water 254 of 255 at the shore down to 0 where it is
// deep. With presentation.pieces.beside both come from a painter. Otherwise they lie side by side in the atlas.
//
// Every pattern has whole turns in 2048 world pixels and in one round of the clock, so neither a border nor time jumps.

const float COAST_TURN = 6.283185307179586;

// The size of the color in texels, and the texel that this pixel shows.
vec2 coastPart() {
#ifdef REND_BESIDE
    return halves(vQuad.y);
#else
    return halves(vQuad.y) * vec2(0.5, 1.0);
#endif
}
vec2 coastPlace() { return (vAt.xy / (2.0 * vSize.xy) + 0.5) * coastPart(); }

#ifndef REND_BESIDE
vec4 coastHalf(vec2 place, float right) {
    vec2 part = coastPart();
    return atlas(halves(vQuad.x) + vec2(right * part.x, 0.0) + clamp(place, vec2(0.5), part - 0.5), 0.0);
}
#endif

// The color that was painted here. Only a look that needs it has to read it.
vec4 coastGround() {
#ifdef REND_BESIDE
    return atlas(coastPlace(), 0.0);
#else
    return coastHalf(coastPlace(), 0.0);
#endif
}

float coastValue(vec2 place) {
#ifdef REND_BESIDE
    return beside(place);
#else
    return coastHalf(place, 1.0).r;
#endif
}

// The value at a place, the same with every driver. Some filter a picture to 8 bits, which moves a line of foam, so here
// the four texels around are mixed. Open water and land are the same all around, and one read shows that.
float coastSmooth(vec2 place, float slope) {
    float value = coastValue(place);
    if (value <= 0.0 || value >= 1.0) return value;
    vec2 first = floor(place - 0.5) + 0.5, part = place - first;
    vec4 four = vec4(coastValue(first), coastValue(first + vec2(1.0, 0.0)), coastValue(first + vec2(0.0, 1.0)), coastValue(first + 1.0));
    vec2 rows = mix(four.xz, four.yw, part.x);
    value = mix(rows.x, rows.y, part.y);
    // Beside a bridge the distance jumps, and what lies between two such values means nothing. No shore is as steep as that
    // over a texel. The steeper it is, the more the nearest value counts.
    vec2 most = max(four.xy, four.zw), least = min(four.xy, four.zw);
    float jump = (max(most.x, most.y) - min(least.x, least.y)) / slope;
    if (jump <= 1.5) return value;
    rows = part.x < 0.5 ? four.xz : four.yw;
    return mix(value, part.y < 0.5 ? rows.x : rows.y, min(2.0 * jump - 3.0, 1.0));
}

float coastSpan() { return float(8u << (vQuad.z >> 11u & 15u)); }

// World pixels from the shore to where the water counts as deep. A painter counts at most 512 texels.
float coastReach() { return min(float(COAST_REACH), coastSpan() * 512.0 / coastPart().y); }

#ifdef COAST_LOOK
// In a file of the game. `fine` is false on a phone. `deep` is how many world pixels it is to the shore, and -1.0 on land.
// `at` is the place in the world and `scale` how many world pixels fall on one of the screen. `turn` goes from 0 to 1 in 68
// seconds, and `own` are the two numbers of the game. The result is opaque.
vec4 coastLook(bool fine, float deep, vec2 at, float scale, float turn, vec2 own);
#else

// Three waves that cross. The second bends the first and the third breaks up the foam.
vec4 coastPlain(bool fine, float deep, float reach, vec2 at, float scale, float turn) {
    vec4 ground = coastGround();
    if (deep < 0.0) return ground;
    vec2 way = at * (COAST_TURN / 2048.0);
    float t = COAST_TURN * turn;
    float bend = sin(dot(way, vec2(7.0, -11.0)) + 5.0 * t);
    float near = clamp(1.0 - deep / reach, 0.0, 1.0), shore = deep / max(scale, 0.25);
    // Most water is open and far from any shore, where all of the foam would come to nothing.
    bool coastal = near > 0.0 || shore < 3.2;
    float foam = 0.0, light = 0.03 * bend;
    if (coastal) {
        // Foam rolls in, 16 pixels from one line to the next, steep in front and thin behind.
        float line = fract(deep / (16.0 * max(scale, 1.0)) + 11.0 * turn + 0.4 * bend);
        foam = smoothstep(0.0, 0.1, line) * (1.0 - smoothstep(0.1, 0.5, line)) * near * near;
    }
    if (fine) {
        float swell = sin(dot(way, vec2(29.0, 41.0)) + 1.7 * bend - 13.0 * t);
        light += 0.035 * swell;
        // What is finer than two pixels would only flicker.
        float clear = clamp(1.6 - 0.3 * scale, 0.0, 1.0);
        if (clear > 0.0) {
            float ripple = sin(dot(way, vec2(-83.0, 61.0)) + 1.3 * swell + 19.0 * t);
            float cross = sin(dot(way, vec2(71.0, 97.0)) - 1.9 * swell - 23.0 * t);
            foam *= mix(0.7, 0.55 + 0.45 * ripple * cross + 0.2 * swell, clear);
            // A net of light on the ground of the shallows, and glints further out.
            float net = 1.0 - abs(ripple + cross) * 0.5;
            light += clear * (0.16 * net * net * net * near + 0.5 * smoothstep(0.86, 1.0, ripple * cross) * (1.0 - 0.7 * near) * (0.5 + 0.5 * swell));
        } else foam *= 0.7;
    } else foam *= 0.6;
    // The water licks the land, and all of it begins there from nothing, so that no pixel is a matter of the last bit.
    if (coastal) {
        float wet = smoothstep(0.0, 0.5, shore);
        foam = 0.75 * wet * clamp(max(foam, 0.45 - 0.45 * smoothstep(0.5, 2.5, shore + 0.6 * bend)), 0.0, 1.0);
        light *= wet;
    }
    vec3 color = ground.rgb * (1.0 + light) + light * vec3(0.10, 0.16, 0.18);
    return vec4(clamp(mix(color, vec3(0.90, 0.97, 0.98), foam), 0.0, 1.0), 1.0);
}
#endif

vec4 coast(int which, vec2 uv, uint data, vec2 effects) {
    float span = coastSpan(), scale = span / (2.0 * vSize.x), reach = coastReach();
    vec2 part = coastPart(), place = uv * part;
    float value = coastSmooth(place, sqrt(span / (part.y * reach))), left = max(1.0 - value * (255.0 / 254.0), 0.0);
    float deep = value > 0.998 ? -1.0 : left * left * reach;
    vec2 at = vec2(uvec2(data >> 15u, data >> 23u) & 255u) * 8.0 + uv * span;
    float turn = float(data & 2047u) / 2048.0;
#ifdef COAST_LOOK
    return coastLook(which == 0, deep, at, scale, turn, effects);
#else
    return coastPlain(which == 0, deep, reach, at, scale, turn);
#endif
}
