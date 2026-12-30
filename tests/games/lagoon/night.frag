// The lagoon with a lamp in the boat, for a test: a look of the game's own on ground that a painter made, with pictures that
// repeat and with numbers of the picture. Land and water are gray and dim outside the lamp.
vec4 coastLook(bool fine, float deep, vec2 at, float scale, float turn, vec2 own) {
    vec3 color = coastGround().rgb;
    if (deep >= 0.0) {
        vec2 way = at / 128.0;
        float level = max(log2(0.5 * scale), 0.0);
        float swell = repeated(0, way + vec2(turn * 8.0, 0.0), level).r;
        if (fine) swell = 0.5 * swell + 0.5 * repeated(1, way.yx * 2.0 - vec2(0.0, turn * 8.0), level + 1.0).g;
        color += 0.4 * (swell - 0.5) * smoothstep(0.0, 4.0, deep);
    }
    float far = distance(spot(), halves(value(0)));
    vec2 size = halves(value(1)); // the radius and how soft its edge is
    float lit = 1.0 - smoothstep(size.x - size.y, size.x, far);
    vec4 wash = vec4(uvec4(value(5) >> 24u, value(5) >> 16u, value(5) >> 8u, value(5)) & 255u) / 255.0;
    color = mix(vec3(dot(color, vec3(0.3, 0.59, 0.11))) * 0.5, color + wash.rgb * wash.a, lit);
    return vec4(mix(color, wash.rgb, 0.8 * (1.0 - smoothstep(0.5, 2.5, abs(far - size.x)))), 1.0);
}
