// Draws rend.Canvas, fragment half. Each host prepends its own language header.
//
// Colors leave premultiplied, so one blend mode serves both covering and adding, where alpha is 0. Nothing here
// depends on neighboring pixels or on time.
uniform sampler2D uAtlas; // premultiplied, with smaller copies
uniform sampler2D uBack;

in vec4 vAt;
flat in vec4 vEdge;
flat in vec4 vColor;
flat in vec4 vShape;
flat in float vLevel;
flat in int vKind;

out vec4 oColor;

const vec3 OUTLINE = vec3(1.0, 0.90, 0.48);

vec4 atlas(vec2 place, float level) {
    return textureLod(uAtlas, clamp(place, vEdge.xy, vEdge.zw) / vec2(textureSize(uAtlas, 0)), level);
}

// How much of the sprite is near this place, for its outline. What lies outside is empty.
float near(vec2 place) {
    if (any(lessThan(place, vEdge.xy - 0.5)) || any(greaterThan(place, vEdge.zw + 0.5))) return 0.0;
    return atlas(place, 0.0).a;
}

vec4 sprite() {
    vec2 place = vAt.zw;
    if ((vKind & 512) == 0) {
        // Pixel art. The border between two texels is one pixel of the screen wide, at any size.
        vec2 wide = max(2.0 * vShape.xy / (vEdge.zw - vEdge.xy + 1.0), 1.0);
        vec2 seam = floor(place + 0.5);
        place = seam + clamp((place - seam) * wide, -0.5, 0.5);
    }
    vec4 color = atlas(place, vLevel) * vec4(vColor.rgb, vColor.a);
    color.rgb = mix(color.rgb, vec3(color.a), vShape.z);
    if (vShape.w > 0.0) {
        float around = max(
            max(max(near(place + vec2(-2, 0)), near(place + vec2(2, 0))), max(near(place + vec2(0, -2)), near(place + vec2(0, 2)))),
            max(max(near(place + vec2(-1, -1)), near(place + vec2(1, -1))), max(near(place + vec2(-1, 1)), near(place + vec2(1, 1)))));
        color += vec4(OUTLINE, 1.0) * (around * vShape.w * vColor.a * (1.0 - color.a));
    }
    return color;
}

// The part of a pixel that lies within `extent` of the middle, along one side.
float covered(float at, float extent) { return clamp(min(at + 0.5, extent) - max(at - 0.5, -extent), 0.0, 1.0); }

// How far inside an ellipse this pixel is, in pixels.
float inside() {
    vec2 unit = vAt.xy / vShape.xy;
    float radius = length(unit), slope = length(unit / vShape.xy);
    return radius < 0.001 ? min(vShape.x, vShape.y) : (1.0 - radius) * radius / slope;
}

void main() {
    int kind = vKind & 255;
    if (kind == 1) oColor = sprite();
    else if (kind == 2) oColor = textureLod(uBack, vAt.xy / (2.0 * vShape.xy) + 0.5, 0.0) * vColor;
    else if (kind == 0) oColor = (vKind & 512) == 0 ? vColor : vColor * (covered(vAt.x, vShape.x) * covered(vAt.y, vShape.y));
    else if (kind == 3) {
        vec2 unit = vAt.xy / vShape.xy;
        float fall = max(1.0 - dot(unit, unit), 0.0);
        oColor = vColor * (fall * fall * fall);
    } else {
        float depth = inside(), cover = clamp(depth + 0.5, 0.0, 1.0);
        if (kind == 4) cover *= clamp(vShape.z * min(vShape.x, vShape.y) - depth + 0.5, 0.0, 1.0);
        oColor = vColor * cover;
    }
    if ((vKind & 256) != 0) oColor.a = 0.0;
}
