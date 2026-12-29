// The best tier of the package `water`. engine/water/src/water.blood packs the words and docs/drawing.md has the rules.
//
// Both materials read the atlas at most once and have no loop.

const float WATER_TURN = 6.283185307179586;

// How far a row stands aside `deep` pixels below the shore, as `sway` in water.blood says it, and the most that it can.
vec2 waterSway(float deep, float phase, float strength) {
    float most = strength * 0.25 * clamp(deep * 0.25, 0.0, 1.0) * (1.0 + deep / 14.0);
    float way = 0.6 * sin(WATER_TURN * (deep * 0.025390625 - 4.0 * phase)) + 0.4 * sin(WATER_TURN * (deep * 0.05859375 + 7.0 * phase));
    return vec2(way * most, most);
}

vec3 waterColor(uint data) {
    vec3 steps = vec3(uvec3(data >> 28u, data >> 24u, data >> 20u) & 15u);
    return steps * steps / 225.0;
}

vec4 water(int which, vec2 uv, uint data, vec2 effects) {
    float phase = float(data & 2047u) / 2048.0, strength = float(data >> 12u & 7u);
    // Pixels of the stage at a zoom of 1. For a mirror, the reach in steps of 16 is above every 250 of them.
    vec2 told = floor(effects * 1000.0 + 0.5), above = which == 0 ? floor(told / 250.0) : vec2(0.0);
    told -= 250.0 * above;
    float high = told.y, deep = told.x + uv.y * high;
    // From pixels of the screen to those of the stage.
    vec2 size = 2.0 * vSize.xy * (high / (2.0 * vSize.y));
    float alpha = float(data >> 15u & 31u) / 31.0;
    if (which == 0) {
        // The quad is wider than its piece by the most that its last row sways.
        float wide = 0.5 * size.x - waterSway(told.x + high, 0.0, strength).y;
        float along = ((uv.x - 0.5) * size.x - waterSway(deep, phase, strength).x) / wide;
        if (abs(along) >= 1.0) return vec4(0.0);
        if ((data & 2048u) != 0u) along = -along;
        // The lowest row of the piece touches the shore.
        vec4 seen = atlas(halves(vQuad.x) + halves(vQuad.y) * vec2(0.5 + 0.5 * along, 1.0 - uv.y), vSize.z);
        // Where a wave breaks, the water shows more of itself.
        float broken = smoothstep(0.35, 1.0, sin(WATER_TURN * (deep * 0.13 - 6.0 * phase))) * min(deep / 12.0, 1.0);
        float left = max(1.0 - deep / (16.0 * (above.x + 4.0 * above.y)), 0.0);
        return seen * vec4(waterColor(data), 1.0) * (alpha * left * (1.0 - 0.45 * broken));
    }
    // Crests lie closer together at the far shore. Whole turns of the phase keep the loop free of a jump.
    float x = uv.x * size.x, y = uv.y * high, t = WATER_TURN * phase;
    float row = 26.0 * log(1.0 + 0.07 * y);
    float bend = sin(0.021 * x + 0.21 * row + 5.0 * t);
    float crest = sin(0.92 * row + 0.034 * x - 11.0 * t + 1.9 * bend) * (0.72 + 0.28 * sin(0.083 * x - 0.4 * row + 7.0 * t));
    float light = smoothstep(0.55, 1.0, crest) * (1.0 - 0.6 * uv.y);
    // The far shore lies in flat light.
    light = max(light, 0.8 * exp(-0.35 * y));
    return vec4(waterColor(data), 0.4) * (alpha * light);
}

#ifndef REND_OWN_MATERIAL
vec4 material(int which, vec2 uv, uint data, vec2 effects) { return water(which, uv, data, effects); }
#endif
