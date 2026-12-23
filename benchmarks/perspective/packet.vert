// Sunskip's live sprites. The atlas cell says what a packet is: the backdrop, which the mesh
// replaces, something lying on the sand, something standing up, or the flat HUD.
// renderer.mjs prepends the language header and the Scene block.

in uvec4 aRect;   // kind, x + 4096, y + 4096, width
in uvec4 aSource; // height, atlas x, atlas y, atlas width
in uvec4 aStyle;  // atlas height, colour (Sunskip only sends white), two unused zeros

out vec3 vWorld;
out vec2 vTexel;
out vec3 vColor;
flat out vec4 vRegion;
flat out int vKind;

const vec2 STAGE = vec2(960.0, 540.0);
const float LIFT = 0.25; // keeps shadows and shells just clear of the sand
const float BIRDS_DROP = 24.0; // the camera looks down, so distant gulls fly lower to stay in the box

void main() {
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    vec2 cell = vec2(aSource.yz), size = vec2(aSource.w, aStyle.x);
    vec2 at = vec2(ivec2(aRect.yz) - 4096) + corner * vec2(aRect.w, aSource.x);
    vWorld = vec3(0.0);
    vTexel = cell + corner * size;
    vColor = vec3(1.0);
    vRegion = vec4(cell, cell + size);

    bool lying = cell.y == 180.0 || cell.y == 164.0;
    if (cell == vec2(0.0)) {
        vKind = HUD;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // the backdrop, outside the view
        return;
    }
    if (cell.y >= 56.0 && !lying) {
        vKind = HUD;
        vec2 screen = vec2(at.x, STAGE.y - at.y) / STAGE * 2.0 - 1.0;
        gl_Position = onStage(vec4(screen, -1.0, 1.0)); // the near plane, in front of everything
        return;
    }

    vKind = CAST;
    vec2 p = vec2(at.x / 3.0 - 160.0, FEET - at.y / 3.0);
    if (lying) {
        float k = RAKE / (RAKE - p.y);
        vWorld = vec3(p.x, EYE_Y + (p.y - EYE_Y) * k + LIFT, EYE_Z * (1.0 - k));
    } else if (cell.y == 32.0 && cell.x >= 380.0) {
        float k = 1.0 - BIRDS_Z / EYE_Z;
        vWorld = vec3(p.x * k, EYE_Y + (p.y - BIRDS_DROP - EYE_Y) * k, BIRDS_Z);
    } else {
        // Crabs walk behind the sandpiper and sparks fly in front, as in the packet order.
        vWorld = vec3(p, cell.y == 0.0 ? 0.0 : cell.x < 368.0 ? -3.0 : 3.0);
    }
    gl_Position = onStage(uView * vec4(vWorld, 1.0));
}
