// Felt under the quilt. `data` is the level in 256ths of the copy to read and `effects` how far it slid. Every channel of the
// pictures counts, also where alpha is low.
vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    vec4 grain = repeated(0, uv * vec2(5.0, 3.0) - 1.5 + effects, float(data) / 256.0);
    vec4 weave = repeated(which, uv.yx * 2.0 + grain.xy * 0.125, 0.0);
    vec3 color = mix(vec3(0.16, 0.3, 0.26), vec3(0.5, 0.42, 0.3), grain.b) * (0.6 + 0.4 * weave.r) + vec3(0.0, 0.1, 0.2) * weave.g;
    return vec4(color + 0.15 * (grain.a - weave.a), 1.0);
}
