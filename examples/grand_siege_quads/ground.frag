// The painted field. `effects.x` is how much of the ground between two texels of the painting is made up here, for
// the views that enlarge it. One unit of `at` is one pixel of the whole field, which is also what the rules count in.
float grain(vec2 p) {
    vec2 cell = floor(p), f = fract(p);
    f = f * f * (3. - 2. * f);
    vec4 h = fract(sin(vec4(0., 1., 57., 58.) + dot(cell, vec2(1., 57.))) * 4375.85);
    return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
}

vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    vec3 ground = texture(uBack, uv).rgb;
    float close = effects.x;
    if (close > 0.) {
        vec2 at = uv * vec2(1536., 864.);
        // Clods, then blades of grass that lean, then grit.
        float clod = grain(at * .9) - .5;
        float blade = grain(vec2(at.x * 5. + at.y * 1.5, at.y * 1.3)) - .5;
        float grit = grain(at * 9.) - .5;
        float green = clamp((ground.g - ground.b) * 4., 0., 1.);
        float light = clod * .5 + blade * mix(.25, .75, green) + grit * .35;
        ground *= 1. + light * close;
        ground += vec3(.05, .045, .01) * smoothstep(.22, .5, blade) * green * close;
    }
    return vec4(ground, 1.);
}
