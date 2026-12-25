// Project the shared course onto the asphalt, including the camera offset,
// curve and lane coordinates used by the Blood traffic simulation.
float noise(vec2 p){
    vec3 h=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
    h+=dot(h,h.yzx+33.33);
    return fract((h.x+h.y)*h.z);
}
vec3 road(vec2 uv){
    vec3 params=floor(vColor.rgb*255.+.5);
    float d=params.r*256.+params.g;
    float steering=(params.b-100.)*1.56;
    float triangle=1600.-abs(mod(d,6400.)-3200.);
    float bend=triangle*(3200.-abs(triangle))/26000.;
    vec2 p=uv*vec2(960.,540.);
    float q=(p.y-248.)/240.;
    float skyX=uv.x*.88+.06+.00025*steering-.0005*bend;
    vec2 sky=vec2(skyX,q<0. ? uv.y*1.35+.083 : .703+q*.235);
    sky.x+=smoothstep(.71,.78,sky.y)*.0016*sin(sky.y*290.+uTime*1.8);
    vec3 horizon=texture(uLake,clamp(sky,.0,.999)).rgb;
    if(q<=.002) return horizon;
    float x=((p.x-480.-bend*(1.-q)*(1.-q))/q+steering);
    float z=170.*(1./q-1.)+d;
    float a=abs(x);
    float aa=.8/q;
    float stripe=(1.-smoothstep(144.-aa,144.+aa,abs(abs(x)-149.)+139.));
    float dash=1.-smoothstep(19.-aa,19.+aa,abs(mod(z,132.)-66.));
    float lane=stripe*dash;
    float grain=noise(floor(vec2(x*.66,z*.056)));
    float grain2=noise(floor(vec2(x*.23,z*.023)));
    vec3 base=mix(vec3(.415,.234,.375),vec3(.151,.084,.213),smoothstep(.0,1.3,q));
    base+=.042*grain+.025*grain2;
    base+=vec3(.26,.045,.115)*exp(-abs(x+290.)*.012)*(.4+grain2);
    base+=vec3(.125,.061,.115)*pow(max(.0,a/460.),3.);
    base+=vec3(.16,.06,.13)*exp(-abs(a-420.)*.017)*grain;
    base+=.032*sin(x*.125+sin(z*.07))*(1.-smoothstep(.21,1.,q));
    base=mix(base,vec3(1.,.82,.61),max(lane,1.-smoothstep(5.-aa,5.+aa,abs(a-431.))));
    // A paved shoulder supports the palms and lamps beyond the lit barrier.
    if(a>449.) {
        float edgeX=a-449.;
        vec3 metal=mix(vec3(.12,.075,.17),vec3(.33,.16,.29),clamp(edgeX*.015,.0,1.));
        metal+=vec3(.65,.35,.33)*(1.-smoothstep(2.,6.+aa,abs(edgeX-12.)));
        metal+=vec3(.13,.45,.65)*exp(-abs(edgeX-18.)*.15);
        metal+=vec3(.78,.44,.46)*(1.-smoothstep(1.,4.+aa,abs(edgeX-209.)));
        // A broad raised promenade with a lip and a distinct outer wall.
        metal=mix(metal,vec3(.115,.045,.18)+grain2*.13,smoothstep(170.-aa,172.+aa,edgeX));
        metal+=vec3(.88,.42,.27)*(1.-smoothstep(1.,5.+aa,abs(edgeX-170.)));
        metal+=.055*grain+.06*grain2;
        metal*=1.-.27*(1.-smoothstep(.8,2.5+aa,abs(mod(z,49.)-24.5)));
        base=mix(metal,horizon,smoothstep(218.-aa,218.+aa,edgeX));
    }
    return mix(horizon,base,smoothstep(0.,.035,q));
}
void main(){
    if(vKind==2) { oColor=vec4(road(vLocal)*uMaterial.z,1.); return; }
    if(vKind==1) {
        vec2 uv=vLocal;
        if(vRegion.x==0&&vRegion.y==0) {
            float steer=vEffect.y-.5;
            uv.x += steer*(.42-uv.y)*.4;
            uv.y += steer*(uv.x-.5)*.12;
            if(any(lessThan(uv,vec2(0)))||any(greaterThan(uv,vec2(1)))) discard;
        }
        oColor=sampleSprite(uv);
    } else oColor=shape(vLocal);
}
