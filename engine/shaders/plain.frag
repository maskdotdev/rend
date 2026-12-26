// The material of a game that brings none. It follows draw.frag and shows the backdrop as it was painted.
void main() {
    if (vKind == 1) oColor = sampleSprite(vLocal);
    else if (vKind == 2) oColor = vec4(texture(uLake, vLocal).rgb * uMaterial.z * vColor.rgb, 1.);
    else oColor = shape(vLocal);
}
