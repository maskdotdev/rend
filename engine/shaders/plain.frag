// The material of a stage that brings none. It follows draw.frag and shows the background as it was painted,
// with slow ripples as wide as the first number of the material.
void main() {
    if (vKind == 1) oColor = sampleSprite(vLocal);
    else if (vKind == 2) {
        vec2 at = vLocal + vec2(sin(uTime + vLocal.y * 40.) * .004 * uMaterial.x, 0.);
        oColor = vec4(texture(uLake, at).rgb * uMaterial.z * vColor.rgb, 1.);
    } else oColor = shape(vLocal);
}
