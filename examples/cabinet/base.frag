// Shared Rend packet shading for the two arcade cartridges. Use the standard
// stage vertex shader and its atlas bounds. Smooth within a region only.
uniform sampler2D uLake;
uniform sampler2D uAtlas;
uniform float uTime;
uniform vec4 uMaterial;
in vec2 vLocal;
in vec2 vTexel;
flat in int vKind;
flat in ivec4 vRegion;
flat in vec4 vColor;
flat in vec2 vRadius;
flat in vec2 vEffect;
out vec4 oColor;

vec4 sampleSprite(vec2 uv) {
    if (vEffect.y == 1.) uv.x = 1. - uv.x;
    vec2 p = mix(vec2(vRegion.xy), vec2(vRegion.zw+1), uv)-.5;
    ivec2 q = ivec2(floor(p));
    vec2 f = fract(p);
    ivec2 lo = clamp(q,vRegion.xy,vRegion.zw);
    ivec2 hi = clamp(q+1,vRegion.xy,vRegion.zw);
    vec4 top = mix(texelFetch(uAtlas,lo,0),texelFetch(uAtlas,ivec2(hi.x,lo.y),0),f.x);
    vec4 bottom = mix(texelFetch(uAtlas,ivec2(lo.x,hi.y),0),texelFetch(uAtlas,hi,0),f.x);
    vec4 texel = mix(top,bottom,f.y) * vColor;
    texel.rgb = mix(texel.rgb,vec3(1.),vEffect.x);
    return texel;
}
vec4 shape(vec2 uv) {
    vec2 p = uv*2.-1.;
    float r = length(p);
    float edge = min(vRadius.x,vRadius.y);
    if(vKind==0) return vColor;
    if(vKind==3) {
        float alpha=max(0.,1.-r*r);
        return vec4(vColor.rgb*1.1,vColor.a*alpha*alpha*alpha*uMaterial.y);
    }
    float mask=clamp((1.-r)*edge,0.,1.);
    if(vKind==4) mask*=clamp((r-1.+vEffect.x)*edge+1.,0.,1.);
    return vec4(vColor.rgb,vColor.a*mask);
}
