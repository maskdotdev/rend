// Lights the diorama and its sprites. Premultiplied alpha out, no colour space conversion.
// renderer.mjs prepends the language header and the Scene block.

uniform sampler2D uAtlas;

in vec3 vWorld;
in vec2 vTexel;
in vec3 vColor;
flat in vec4 vRegion; // the atlas cell this may read
flat in int vKind;

out vec4 oColor;

const vec3 KEY = vec3(0.46, 0.68, 0.57);
const vec3 WARM = vec3(1.0, 0.56, 0.30);

// Whole texels with edges one screen pixel soft. At a whole-number scale this is exactly nearest.
vec4 art() {
    vec2 seam = floor(vTexel + 0.5);
    vec2 at = seam + clamp((vTexel - seam) / max(fwidth(vTexel), 1e-5), -0.5, 0.5);
    return textureLod(uAtlas, clamp(at, vRegion.xy + 0.5, vRegion.zw - 0.5) / vec2(textureSize(uAtlas, 0)), 0.0);
}

// Long slow glints on the night sea, and the lit box spilling over it.
vec3 sea() {
    float band = vWorld.z * 0.16 + 2.0 * sin(vWorld.x * 0.011 + uCamera.w);
    float glint = sin(band) * sin(vWorld.x * 0.027 + vWorld.z * 0.043 - uCamera.w * 2.0);
    glint = smoothstep(0.72, 0.98, glint) * (1.0 - smoothstep(0.2, 1.2, fwidth(band)));
    float spill = exp(-length((vWorld.xz - vec2(30.0, 40.0)) * vec2(0.0065, 0.010)));
    vec3 water = mix(vec3(0.035, 0.065, 0.17), vColor, 1.0 - smoothstep(-1800.0, -100.0, vWorld.z));
    return water + WARM * spill * (0.30 + glint) + vec3(0.10, 0.17, 0.30) * glint * 0.6;
}

void main() {
    vec4 texel = art();
    vec3 facet = cross(dFdx(vWorld), dFdy(vWorld));
    float warmth = exp(-distance(vWorld, SUN) / 80.0);

    if (vKind == HUD) {
        oColor = texel;
    } else if (vKind == ART || vKind == CAST) {
        // Sprites stop at the box's own walls.
        if (vKind == CAST && abs(vWorld.x) > 160.0 * (1.0 - vWorld.z / EYE_Z)) discard;
        oColor = vec4(texel.rgb * vColor * (1.0 + 0.35 * WARM * warmth), texel.a);
    } else if (vKind == SEA) {
        oColor = vec4(sea(), 1.0);
    } else if (vKind == LIGHT) {
        oColor = vec4(vColor + WARM * warmth * 0.5, 1.0);
    } else {
        facet = normalize(facet);
        vec3 color = vColor * (0.42 + 0.68 * max(dot(facet, KEY), 0.0) + 1.4 * WARM * warmth);
        if (vKind == GOLD) {
            float shine = max(dot(reflect(-KEY, facet), normalize(uCamera.xyz - vWorld)), 0.0);
            color += vec3(1.0, 0.86, 0.58) * 0.75 * pow(shine, 14.0);
        }
        oColor = vec4(color, 1.0);
    }
    if (oColor.a < 0.02) discard; // clear pixels must not reach the depth buffer
}
