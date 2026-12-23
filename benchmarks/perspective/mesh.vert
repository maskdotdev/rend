// The diorama's own triangles. renderer.mjs prepends the language header and the Scene block.

in vec3 aPosition;
in vec2 aTexel;  // atlas position in texels, unused by painted parts
in vec3 aColor;
in vec2 aTraits; // kind, then how far the water lifts this corner

out vec3 vWorld;
out vec2 vTexel;
out vec3 vColor;
flat out vec4 vRegion;
flat out int vKind;

void main() {
    vWorld = aPosition;
    vWorld.y += aTraits.y * sin(aPosition.x * 0.045 + aPosition.z * 0.7 + uCamera.w * 2.0);
    vTexel = aTexel;
    vColor = aColor;
    vRegion = vec4(0.0, 0.0, 320.0, 180.0); // the backdrop
    vKind = int(aTraits.x);
    gl_Position = onStage(uView * vec4(vWorld, 1.0));
}
