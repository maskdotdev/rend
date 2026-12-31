#define REND_OWN_MATERIAL
// A painted drawer. Its second texture has 0 on the body, grows to the rim of the wings and is 1 on the paper. `data` is the
// time in ticks, and a light runs over the wings only. It fades towards the paper, because cards differ in the last bits of what a filter gives.
vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    vec4 color = atlas(uv * 256.0, 0.0);
    float off = beside(uv * 256.0);
    float light = smoothstep(0.1, 0.0, abs(fract(float(data & 255u) / 256.0 + off * 0.5) - 0.5)) * min(4.0 - off * 4.0, 1.0) * color.a;
    return color + vec4(vec3(0.35 * light), 0.0);
}
