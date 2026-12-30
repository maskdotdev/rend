#define REND_OWN_MATERIAL
// 0 is a slab with a faint shine, which leaves no pixel open. 1 is the dust that lies there until the slabs do.
vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    if (which == 0) {
        vec4 color = atlas(uv * 256.0, 0.0);
        return vec4(min(color.rgb + 0.06 * uv.x * uv.y, 1.0), 1.0);
    }
    vec2 at = uv * 6.0 + float(data & 255u);
    float dust = 0.0;
    for (int i = 0; i < 5; i++) {
        dust += (0.5 + 0.5 * sin(at.x + 1.7 * sin(at.y))) / float(2 << i);
        at = at.yx * 1.9 + 0.7;
    }
    return vec4(vec3(0.20, 0.17, 0.14) + 0.25 * dust, 1.0);
}
