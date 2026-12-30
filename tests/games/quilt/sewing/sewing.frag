// Cloth, a seam around it and a button. src/sewing.blood says what `data` holds.
vec3 sewingColor(uint data) { return vec3(uvec3(data >> 24u, data >> 16u, data >> 8u) & 255u) / 255.0; }

vec4 sewing(int which, vec2 uv, uint data, vec2 effects) {
    vec2 from = abs(uv - 0.5) * 2.0;
    if (which == 0) {
        vec2 thread = 0.5 + 0.5 * cos(uv * float(SEWING_THREADS) * 6.283185307179586);
        return vec4(sewingColor(data) * (0.8 + 0.2 * thread.x * thread.y), 1.0);
    }
    if (which == 1) {
#ifdef SEWING_SEAM
        float edge = max(from.x, from.y);
        float inside = smoothstep(0.78, 0.82, edge) * (1.0 - smoothstep(0.88, 0.92, edge));
        float along = from.x > from.y ? uv.y : uv.x;
        return vec4(sewingColor(data), 1.0) * inside * smoothstep(0.35, 0.45, abs(fract(along * 8.0) - 0.5) * 2.0);
#else
        return vec4(0.0);
#endif
    }
    float wide = length(from);
    float holes = smoothstep(0.1, 0.16, length(from - vec2(0.3, 0.0))) * smoothstep(0.1, 0.16, length(from - vec2(0.0, 0.3)));
    return vec4(sewingColor(data) * (1.2 - 0.4 * wide) * holes, 1.0) * (1.0 - smoothstep(0.92, 1.0, wide));
}
