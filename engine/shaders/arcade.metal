#include <metal_stdlib>
using namespace metal;

// Same indexed BGRA file as the CPU renderer. Palette values are straight alpha.
struct Atlas {
    uint colors[256];
    uchar indices[512 * 256];
};

static uint4 sample_packet(constant uint *p, device const Atlas &atlas, uint2 local) {
    uint tint = p[9]; // 0xRRGGBBAA
    uint4 color = (uint4(tint) >> uint4(24, 16, 8, 0)) & 255u;
    if (p[0] == 0) return color;
    uint2 source = uint2(p[7], p[8]);
    uint2 size = uint2(p[3], p[4]) / 3;
    // raster.read_source requires positive dimensions and exact positive integer scales.
    uint2 offset = all(size == source) ? local : local / (size / source);
    uint index = atlas.indices[(p[6] + offset.y) * 512 + p[5] + offset.x];
    uint4 pixel = (uint4(atlas.colors[index]) >> uint4(16, 8, 0, 24)) & 255u;
    return tint == 0xffffffffu ? pixel : (pixel * color + 127u) / 255u;
}

// Blood has already checked the entire packet list. One thread writes one pixel.
// Blending in packet order with integer rounding makes readback match the Blood rasterizer.
kernel void rend_draw(constant uint *frame [[buffer(0)]], device const Atlas &atlas [[buffer(1)]],
                      texture2d<float, access::write> picture [[texture(0)]],
                      uint2 pixel [[thread_position_in_grid]]) {
    uint3 result = 0;
    for (uint i = 0; i < frame[32]; ++i) {
        constant uint *p = frame + 40 + i * 12;
        // A negative offset wraps, so one unsigned comparison clips both edges.
        uint2 delta = pixel * 3 + 4096u - uint2(p[1], p[2]);
        if (any(delta >= uint2(p[3], p[4]))) continue;
        uint4 c = sample_packet(p, atlas, delta / 3);
        if (c.a == 255) result = c.rgb;
        else if (c.a != 0) result = (c.rgb * c.a + result * (255u - c.a) + 127u) / 255u;
    }
    picture.write(float4(float3(result) / 255.f, 1.f), pixel);
}
