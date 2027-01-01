const int GLOW_STRIP = 4; // Keep first. Lets hosts recognize artwork with the longer strip.
// Draws rend.Canvas, vertex half. Each host prepends its own language header.
//
// One instance is one rend.Quad and becomes a strip of 4 or 8 corners. docs/drawing.md has the rules that every
// renderer follows. Places are in pixels of the screen from the top left, y down.
uniform vec2 uStage;  // what the game calls its width and height
uniform vec2 uScreen; // how many pixels of the screen that covers
uniform sampler2D uAtlas;
// @PAGE@ uniform sampler2D uPage@N@;
// @PIECES@ uniform highp sampler2DArray uPieces;
// @LIBRARY@ uniform highp sampler2D uLibrary;

// @CLIPS@ layout(std140) uniform Clips { uvec4 uBoxes[255]; };
// @VALUES@ flat out uvec4 vValues; // the numbers of this picture, which take the first two boxes
// @VALUES@ flat out uvec4 vMore;
// @VALUES@ out vec2 vSpot; // the place on the stage
// @CLIPS@ out vec4 vEdges; // how far inside the box, from its left, top, right and bottom

in uvec4 aPlace; // x and y, each with the upper bits of a size, then the lower bits of both sizes, then from
in uvec4 aStyle; // part, color, effects, kind

#ifdef REND_SUBPIXEL_4
flat out float vMargin; // -1 for a straight hard edge, otherwise the coverage beyond each side
#endif
out vec4 vAt;         // local pixels, then atlas texels or normalized coordinates for a glow
flat out uvec4 vQuad; // from, part, color, effects with the kind and its flags in the upper bits
// @PAGES@ flat out uint vPage;
flat out vec3 vSize;  // half the size, then how often the atlas is halved
flat out vec2 vSheet; // the size of the page in texels. Four corners ask for it, and no pixel has to

const float LEVELS = 3.0; // the smallest copy of the atlas has an eighth of its width

vec2 halves(uint both) { return vec2(uvec2(both, both >> 16u) & 65535u); }

vec2 sheet() {
    // @PICK@ return vec2(textureSize(uPage@N@, 0));
    return vec2(textureSize(uAtlas, 0));
}

void main() {
    // IDs 0..3 draw an ordinary rectangle. In a long strip, IDs 4..7 do the same
    // and 8..11 repeat its last point unless the glow below uses all eight.
    int point = gl_VertexID < 8 ? (gl_VertexID & 3) : 3;
    vec2 corner = vec2(point & 1, point >> 1) * 2.0 - 1.0;
    vec2 scale = uScreen / uStage;
    vec2 middle = vec2(ivec2(aPlace.xy) << 8 >> 8) / 256.0 * scale;
    vec2 extent = vec2(uvec2(aPlace.z & 65535u, aPlace.z >> 16u) | aPlace.xy >> 24u << 16u) / 256.0 * scale;
    // A zero-area strip can round to a thin triangle on a diagonal. Keep divisions finite, then cull all four
    // vertices together at the end. Some OpenGL drivers need every path to set all the varyings.
    bool empty = extent.x == 0.0 || extent.y == 0.0;
    extent = empty ? vec2(1.0) : extent;
    uint kind = aStyle.w & 255u, turn = aStyle.w >> 16u;
    bool fine = (aStyle.w & 512u) != 0u, mirror = (aStyle.w & 1024u) != 0u;
    bool soft = kind == 4u || kind == 5u || kind == 0u && fine;
    // @ROUND@ soft = soft || kind == 7u;
    // @PAGES@ vPage = aStyle.z >> 20u & 15u;
    vSheet = sheet();
    // @PIECES@ // The host has put above the layer how often the sides of what is there are halved.
    // @PIECES@ if (vPage == 14u) vSheet = vec2(textureSize(uPieces, 0).xy) * exp2(float(aPlace.w >> 16u & 15u));
    // @ROUND@ // A box reads no page, so the radius of its corners and the thickness of its frame take that place. Without a frame it
    // @ROUND@ // is thicker than it is deep.
    // @ROUND@ if (kind == 7u) {
    // @ROUND@     float least = min(extent.x, extent.y);
    // @ROUND@     vec2 bend = halves(aPlace.w) / 16.0 * min(scale.x, scale.y);
    // @ROUND@     vSheet = vec2(min(bend.x, least), bend.y > 0.0 ? bend.y : 2.0 * least + 1.0);
    // @ROUND@ }
    vQuad = uvec4(aPlace.w, aStyle.x, aStyle.y, (aStyle.z & 1048575u) | (aStyle.w & 4095u) << 20u);
    // @LIBRARY@ // The host has put into `from` where a picture lies in squares of 8 texels, and above how often the sides of what is
    // @LIBRARY@ // there are halved. The pixels get a source on a sheet as large as if nothing were, counted from the last multiple of 256
    // @LIBRARY@ // squares, or `from` could not hold it. Those multiples and the halves go above the page.
    // @LIBRARY@ uint halved = 0u;
    // @LIBRARY@ if (vPage == 15u) {
    // @LIBRARY@     halved = aPlace.w >> 22u & 3u;
    // @LIBRARY@     vSheet = vec2(textureSize(uLibrary, 0)) * float(1u << halved);
    // @LIBRARY@     vQuad.x = (aPlace.w & 255u | (aPlace.w >> 11u & 255u) << 16u) << (3u + halved);
    // @LIBRARY@     vPage |= (aPlace.w >> 8u & 7u) << 4u | (aPlace.w >> 19u & 7u) << 7u | halved << 10u;
    // @LIBRARY@ }

    // The way along the quad's own upper side. Quarter turns have straight edges, so theirs has to be exact.
    float angle = float(turn) * 9.587379924285257e-5; // 2 pi / 65536
    uint quarter = turn >> 14u;
    bool straight = (turn & 16383u) == 0u;
    vec2 side = !straight ? vec2(cos(angle), sin(angle)) : (quarter & 1u) == 0u ? vec2(1.0 - float(quarter), 0.0) : vec2(0.0, 2.0 - float(quarter));

    // Trim only the transparent corners of a straight, unclipped glow. Each diagonal
    // stays outside the unit circle even after snapping both axes toward the center
    // by 257/512 of a pixel: 1 + 0.48 - 2 * (257/512) / 16 > sqrt(2).
    if (gl_VertexID >= GLOW_STRIP && kind == 3u && turn == 0u && (aStyle.z >> 24u) == 0u && min(extent.x, extent.y) >= 16.0) {
        if (aPlace.w != 0u) {
            // An opaque panel covers one complete edge. Shrink just that side
            // before snapping. Keep the original center and extent for vAt.
            vec2 cut = vec2(ivec2(aPlace.w << 16u, aPlace.w) >> 16) / 32768.0;
            corner = corner * (1.0 - abs(cut)) + cut;
        } else {
            int row = (gl_VertexID - GLOW_STRIP) >> 1;
            vec2 edge = row == 0 || row == 3 ? vec2(0.48, 1.0) : vec2(1.0, 0.48);
            corner = vec2(float(gl_VertexID & 1) * 2.0 - 1.0, row < 2 ? -1.0 : 1.0) * edge;
        }
    }

    // A soft edge reaches half a pixel past the shape. A straight hard one begins with the first pixel whose middle
    // lies in it. Without the small part taken off here, cards would disagree about an edge right on such a middle.
    vec2 at = corner * (soft ? extent + 0.5 : extent), shown = vec2(at.x * side.x - at.y * side.y, at.x * side.y + at.y * side.x);
#ifdef REND_SUBPIXEL_4
    // A coarse rasterizer rounds each corner before interpolation. Keep the texture anchored to the original
    // quad. Allow two grid steps for rounding and test the true coverage in the fragment.
    vMargin = soft ? 0.5 : straight ? -1.0 : 0.0;
    if (vMargin >= 0.0) {
        if (!straight) side = normalize(side);
        at = corner * (extent + (vMargin + 0.125));
        shown = vec2(at.x * side.x - at.y * side.y, at.x * side.y + at.y * side.x);
        shown = floor((middle + shown) * 16.0 + 0.5) / 16.0 - middle;
        at = vec2(shown.x * side.x + shown.y * side.y, shown.y * side.x - shown.x * side.y);
    }
#endif
    if (!soft && straight) {
        shown = ceil(middle + shown - 0.501953125) - middle;
        at = vec2(shown.x * side.x + shown.y * side.y, shown.y * side.x - shown.x * side.y);
    }

    // The four edges of the box as whole pixels of the screen. Split the product at the stage pixel so a large
    // screen cannot overflow. Adding just under 255/512 before flooring gives ceil(edge - 257/512) exactly.
    // @CLIPS@ uint box = aStyle.z >> 24u;
    // @CLIPS@ vEdges = vec4(1.0);
    // @CLIPS@ if (box != 0u) {
    // @CLIPS@     uvec4 edges = uBoxes[box - 1u], stage = uvec4(uStage.xyxy), screen = uvec4(uScreen.xyxy);
    // @CLIPS@     uvec4 whole = (edges >> 8u) * screen;
    // @CLIPS@     uvec4 rest = (whole % stage) * 256u + (edges & 255u) * screen + (255u * stage - 1u) / 2u;
    // @CLIPS@     vec4 bounds = vec4(whole / stage + rest / (stage * 256u));
    // @CLIPS@     if (straight) {
    // @CLIPS@         // Its sides run along the box, so it can end there and no card has to paint what is cut away.
    // @CLIPS@         shown = clamp(middle + shown, bounds.xy, bounds.zw) - middle;
    // @CLIPS@         at = vec2(shown.x * side.x + shown.y * side.y, shown.y * side.x - shown.x * side.y);
    // @CLIPS@     } else {
    // @CLIPS@         vEdges = vec4(middle + shown - bounds.xy, bounds.zw - (middle + shown));
    // @CLIPS@     }
    // @CLIPS@ }
    vec2 part = halves(aStyle.x), way = at / extent;
    // Glows have no texture. Interpolate their normalized position in its place,
    // keeping local pixels for the coverage test on coarse rasterizers.
    vAt = vec4(at, kind == 3u ? way : halves(aPlace.w) + part * (0.5 + 0.5 * (mirror ? vec2(-way.x, way.y) : way)));
    // @PIECES@ if (vPage == 14u) vAt.zw = part * (0.5 + 0.5 * (mirror ? vec2(-way.x, way.y) : way));
    // @LIBRARY@ if ((vPage & 15u) == 15u) vAt.zw = halves(vQuad.x) + part * (0.5 + 0.5 * (mirror ? vec2(-way.x, way.y) : way));

    vec2 shrink = part / (2.0 * extent);
    vSize = vec3(extent, fine ? clamp(log2(max(max(shrink.x, shrink.y), 1.0)), 0.0, LEVELS) : 0.0);
    // @LIBRARY@ vSize.z = max(vSize.z, float(halved));
    // @ROUND@ if (kind == 7u) vSize.z = min(2.0 * extent.x, 1.0) * min(2.0 * extent.y, 1.0); // what is smaller than a pixel fills only that much

    vec2 place = (middle + shown) / uScreen;
    // @VALUES@ vValues = uBoxes[0];
    // @VALUES@ vMore = uBoxes[1];
    // @VALUES@ vSpot = place * uStage;
    gl_Position = empty ? vec4(2.0, 2.0, 0.0, 1.0) : vec4(place.x * 2.0 - 1.0, 1.0 - place.y * 2.0, 0.0, 1.0);
}
