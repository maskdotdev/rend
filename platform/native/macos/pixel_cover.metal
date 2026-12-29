// Lays the light over the whole picture. 0.5 in it leaves a color alone and 1 doubles it.
#include <metal_stdlib>
using namespace metal;
struct Cover { float4 place [[position]]; float2 at; };
vertex Cover cover_vertex(uint index [[vertex_id]]) {
    float2 at = float2((index << 1) & 2, index & 2);
    return {float4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0), at};
}
fragment float4 cover_fragment(Cover in [[stage_in]], texture2d<float> light [[texture(0)]],
                               sampler smooth [[sampler(0)]]) {
    return float4(light.sample(smooth, in.at, level(0.0)).rgb, 1.0);
}
