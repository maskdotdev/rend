// The waterfall, flickering wisps, maple leaves and warm mist all use
// simulation time. They can be paused or scrubbed to the exact same frame.
vec4 lantern(vec2 uv){
    vec2 p=(uv-vec2(.5,.66))*vec2(2.,2.8);
    float lobe=max(-p.y,0.);
    p.x+=sin(8.*p.y+5.*uTime)*.095*lobe-.26*lobe*lobe;
    p.x*=1.+lobe*lobe*1.5;
    float d=length(p*vec2(1.33,.91))-lobe*.34;
    float m=1.-smoothstep(.68,.8,d);
    vec3 col=mix(vec3(1.,.45,.035),vec3(1.,1.,.68),1.-smoothstep(.32,.56,d));
    col+=vec3(.15,.65,.45)*(1.-smoothstep(.02,.08,abs(d-.7)));
    return vec4(col,m);
}
void main(){
    if(vKind==2) {
        vec2 uv=vLocal;
        float fall=smoothstep(.49,.57,uv.x)*(1.-smoothstep(.58,.63,uv.x))*
                    smoothstep(.31,.38,uv.y)*(1.-smoothstep(.5,.67,uv.y));
        uv.x+=fall*.00066*sin(uv.y*125.-uTime*11.+uv.x*73.);
        vec3 view=texture(uLake,uv).rgb;
        view+=vec3(.065,.108,.095)*fall*max(0.,sin(uv.x*554.+sin(uv.y*36.-uTime*6.)));
        float mist=sin(18.*uv.x+sin(33.*uv.y)+uTime*.35)*.4+.6;
        view+=vec3(.042,.073,.062)*mist*smoothstep(.44,.7,uv.y);
        oColor=vec4(view*uMaterial.z*vColor.rgb,1.);
    } else if(vKind==1) {
        vec2 uv=vLocal;
        if(vEffect.y==.5){
            // Falling maple silhouettes. The apparent width varies during a flip.
            float a=uTime*2.5+17.*gl_FragCoord.x*.001;
            vec2 p=(uv-.5)*2.;
            p.x/=max(.26,abs(cos(a)));
            float r=length(p);
            float limit=.52+.25*cos(5.*atan(p.y,p.x)+a);
            oColor=vec4(1.,.24,.035,(1.-smoothstep(limit-.09,limit,r))*.88);
        } else {
            // Brambles that hang from the sky are the ones from the ground, upside down.
            if(vEffect.y==.25) uv.y=1.-uv.y;
            oColor=sampleSprite(uv);
        }
    } else if(vKind==4 && vEffect.x>.99) oColor=lantern(vLocal);
    else oColor=shape(vLocal);
}
