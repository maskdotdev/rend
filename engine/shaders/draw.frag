// Shades the packets of a game that draws for the web, for a material that adds main(). Use the standard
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

// One smooth sample, with the color weighted by its cover so that a cut-out has no dark rim.
vec4 sampleTexel(vec2 p) {
    ivec2 q = ivec2(floor(p));
    vec2 f = fract(p);
    ivec2 lo = clamp(q,vRegion.xy,vRegion.zw);
    ivec2 hi = clamp(q+1,vRegion.xy,vRegion.zw);
    vec4 a = texelFetch(uAtlas,lo,0), b = texelFetch(uAtlas,ivec2(hi.x,lo.y),0);
    vec4 c = texelFetch(uAtlas,ivec2(lo.x,hi.y),0), d = texelFetch(uAtlas,hi,0);
    a.rgb*=a.a; b.rgb*=b.a; c.rgb*=c.a; d.rgb*=d.a;
    return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
}
vec4 sampleSprite(vec2 uv) {
    if (vEffect.y == 1.) uv.x = 1. - uv.x;
    vec2 p = mix(vec2(vRegion.xy), vec2(vRegion.zw+1), uv)-.5;
    // A sprite drawn far smaller than its painting averages the texels under each pixel, so
    // distant things stay whole instead of glittering.
    vec2 wide = fwidth(vTexel);
    ivec2 n = clamp(ivec2(ceil(wide*.5)),1,4);
    vec4 texel = vec4(0);
    for(int y=0;y<n.y;y++) for(int x=0;x<n.x;x++)
        texel += sampleTexel(p+((vec2(x,y)+.5)/vec2(n)-.5)*wide);
    texel /= float(n.x*n.y);
    if(texel.a>0.) texel.rgb/=texel.a;
    texel *= vColor;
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
