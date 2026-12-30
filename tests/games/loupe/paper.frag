// An old sheet and the stamps on it. Both are gray and dim except under the magnifier, whose place, size, rim and wash are
// numbers of the picture, so nothing has to be drawn over them.

// Two signed halves of a number, in 16ths of a stage pixel.
vec2 paperPlace(uint both) { return vec2(ivec2(uvec2(both << 16u, both)) >> 16) / 16.0; }
vec4 paperColor(uint rgba) { return vec4(uvec4(rgba >> 24u, rgba >> 16u, rgba >> 8u, rgba) & 255u) / 255.0; }

vec3 paperSeen(vec3 color) {
    float far = distance(spot(), paperPlace(value(0)));
    vec2 size = paperPlace(value(1)); // the radius and how soft its edge is
    float under = 1.0 - smoothstep(size.x - size.y, size.x, far);
    vec4 rim = paperColor(value(2)), wash = paperColor(value(3));
    color = mix(vec3(dot(color, vec3(0.3, 0.59, 0.11))) * 0.45, color + wash.rgb * wash.a, under);
    // Dust that drifts across the stage, whatever lies below it.
    vec2 drift = paperPlace(value(4));
    float dust = sin((spot().x + drift.x) * 0.21) * sin((spot().y + drift.y) * 0.17);
    color += float(value(7)) / 1000.0 * dust * dust;
    return mix(color, rim.rgb, rim.a * (1.0 - smoothstep(1.0, 3.0, abs(far - size.x))));
}

vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    if (which == 0) {
        vec2 at = uv * vec2(960.0, 320.0);
        vec3 ink = 0.5 + 0.5 * sin(at.x * vec3(0.031, 0.043, 0.057) + at.y * vec3(0.047, 0.029, 0.037));
        return vec4(paperSeen(mix(vec3(0.86, 0.78, 0.62), ink, 0.35)), 1.0);
    }
    // A stamp with a soft rim, so that it covers the same wherever its edge falls between two pixels.
    float inside = 1.0 - smoothstep(0.7, 1.0, 2.0 * distance(uv, vec2(0.5)));
    return vec4(paperSeen(vec3(0.85, 0.12, 0.1)), 1.0) * inside;
}
