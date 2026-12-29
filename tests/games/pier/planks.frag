// Boards with dark gaps, `data` of them side by side. The two numbers after 0 belong to the water.
vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    if (which != 0) return water(which - 1, uv, data, effects);
    float along = fract(uv.x * float(data));
    float board = floor(uv.x * float(data));
    float gap = smoothstep(0.0, 0.06, along) * smoothstep(0.0, 0.06, 1.0 - along);
    vec3 wood = mix(vec3(0.38, 0.28, 0.2), vec3(0.5, 0.38, 0.27), fract(board * 0.37));
    return vec4(wood * (0.35 + 0.65 * gap) * (1.0 - 0.3 * uv.y), 1.0);
}
