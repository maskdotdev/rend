// Draws rend.Canvas, vertex half. Each host prepends its own language header.
//
// One instance is one rend.Quad and becomes a strip of 4 corners. docs/drawing.md has the rules that every
// renderer follows. Places are in pixels of the screen from the top left, y down.
uniform vec2 uStage;  // what the game calls its width and height
uniform vec2 uScreen; // how many pixels of the screen that covers

in uvec4 aPlace; // x and y with a sign, size, from
in uvec4 aStyle; // part, color, effect, kind

out vec4 vAt;          // from the middle of the quad along its own sides, then the place in the atlas in texels
flat out vec4 vEdge;   // the first and last place that may be read there
flat out vec4 vColor;  // premultiplied
flat out vec4 vShape;  // half the size, then both effects as 0 to 1
flat out float vLevel; // how often the atlas is halved
flat out int vKind;    // the kind with its flags

const float LEVELS = 3.0; // the smallest copy of the atlas has an eighth of its width

vec2 halves(uint both) { return vec2(uvec2(both, both >> 16u) & 65535u); }

void main() {
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1); // top left, top right, bottom left, bottom right
    vec2 scale = uScreen / uStage;
    vec2 extent = halves(aPlace.z) / 16.0 * scale, from = halves(aPlace.w), part = halves(aStyle.x);
    uint rgba = aStyle.y;
    vColor = vec4(uvec4(rgba >> 24u, rgba >> 16u, rgba >> 8u, rgba) & 255u) / 255.0;
    vColor.rgb *= vColor.a;
    vShape = vec4(extent, halves(aStyle.z) / 1000.0);
    vKind = int(aStyle.w & 65535u);
    int kind = vKind & 255;

    // A soft edge reaches half a pixel past the shape.
    bool soft = kind == 4 || kind == 5 || kind == 0 && (vKind & 512) != 0;
    vec2 at = (corner * 2.0 - 1.0) * (soft ? extent + 0.5 : extent);
    if ((vKind & 1024) != 0) corner.x = 1.0 - corner.x;
    vAt = vec4(at, from + corner * part);
    vEdge = vec4(from + 0.5, from + part - 0.5);
    vec2 shrink = part / (2.0 * extent);
    vLevel = (vKind & 512) != 0 ? clamp(log2(max(max(shrink.x, shrink.y), 1.0)), 0.0, LEVELS) : 0.0;

    uint turn = aStyle.w >> 16u;
    if (turn != 0u) {
        float angle = float(turn) * 9.587379924285257e-5; // 2 pi / 65536
        float c = cos(angle), s = sin(angle);
        at = vec2(at.x * c - at.y * s, at.x * s + at.y * c);
    }
    vec2 place = (vec2(ivec2(aPlace.xy)) / 256.0 * scale + at) / uScreen;
    gl_Position = vec4(place.x * 2.0 - 1.0, 1.0 - place.y * 2.0, 0.0, 1.0);
}
