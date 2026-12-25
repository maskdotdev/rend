// Project the shared course onto the asphalt, including the camera offset,
// curve and lane coordinates used by the Blood traffic simulation.
float noise(vec2 p){
    vec3 h=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
    h+=dot(h,h.yzx+33.33);
    return fract((h.x+h.y)*h.z);
}
// One grain of asphalt, `cell` units of road wide and long, or their average where a pixel is too coarse
// to hold it. The distance wraps every 12936 units, so a length has to divide that. It also has to be
// more than twice what the car covers in a tick, or the grain seems to stand still or run backwards.
float asphalt(vec2 at,vec2 cell,vec2 pixel){
    vec2 seen=1.-smoothstep(.35,1.,pixel/cell);
    float column=floor(at.x/cell.x);
    float row=floor(at.y/cell.y+noise(vec2(column,7.))); // no seams straight across the road
    return mix(.5,noise(vec2(column,mod(row,12936./cell.y))),seen.x*seen.y);
}
// The same six hours as daylight() in scene.blood.
vec3 daylight(float hour){
    vec3 hours[6]=vec3[6](vec3(1.),vec3(.957,.749,.816),vec3(.647,.561,.847),
        vec3(.498,.525,.812),vec3(.561,.624,.91),vec3(1.,.851,.761));
    float t=clamp(hour,0.,1.)*5.;
    int i=int(min(floor(t),4.));
    return mix(hours[i],hours[i+1],t-float(i));
}
vec3 road(vec2 uv){
    uvec4 b=uvec4(vColor*255.+.5);
    uint word=b.r<<24|b.g<<16|b.b<<8|b.a;
    float d=float(word>>18);
    float steering=float(word>>9&511u)-256.;
    float rush=float(word>>7&3u)/3.;
    float hour=(float(word&127u)-1.)/126.;
    vec3 light=daylight(hour);
    float night=1.-smoothstep(.5,.95,light.r);
    float near=vEffect.x*1000.-500.;
    float far=vEffect.y*1000.-500.;
    vec2 p=uv*vec2(960.,540.);
    float dotSize=fwidth(p.y);
    float q=(p.y-248.)/240.;
    float skyX=uv.x*.80+.10+.0002*steering-.00016*(near+far);
    vec2 sky=vec2(skyX,q<0. ? uv.y*1.35+.083 : .703+q*.235);
    sky.x+=smoothstep(.71,.78,sky.y)*.0016*sin(sky.y*290.+uTime*1.8);
    vec3 horizon=texture(uLake,clamp(sky,.0,.999)).rgb*light*mix(1.,.8,night);
    // At speed the edges of the view smear away from the vanishing point.
    vec2 out2=(p-vec2(480.+near+far,250.))/vec2(480.,290.);
    float spoke=atan(out2.y,out2.x)*70.;
    float ray=noise(vec2(floor(spoke),floor(uTime*20.)));
    float thin=1.-abs(fract(spoke)*2.-1.);
    float streak=rush*smoothstep(.9,1.,ray)*thin*thin*smoothstep(.55,1.5,length(out2))*.26;
    horizon+=streak*vec3(.55,.8,1.);
    if(q<=.002) return horizon;
    float far4=(1.-q)*(1.-q);
    far4*=far4;
    float shift=near*(1.-q)*(1.-q)+far*far4*far4;
    float x=((p.x-480.-shift)/q+steering);
    float z=170.*(1./q-1.)+d;
    float a=abs(x);
    float aa=.8/q;
    float stripe=(1.-smoothstep(144.-aa,144.+aa,abs(abs(x)-149.)+139.));
    float dash=1.-smoothstep(19.-aa,19.+aa,abs(mod(z,132.)-66.));
    float lane=stripe*dash;
    // How much road one pixel covers, across and along.
    vec2 pixel=dotSize*vec2(1./q,170./(240.*q*q));
    float grain=asphalt(vec2(x,z),vec2(5.,44.),pixel);
    float grain2=asphalt(vec2(x,z),vec2(11.,132.),pixel);
    vec3 base=mix(vec3(.415,.234,.375),vec3(.151,.084,.213),smoothstep(.0,1.3,q));
    base+=.042*grain+.025*grain2;
    base+=vec3(.26,.045,.115)*exp(-abs(x+290.)*.012)*(.4+grain2);
    base+=vec3(.125,.061,.115)*pow(max(.0,a/460.),3.);
    base+=vec3(.16,.06,.13)*exp(-abs(a-420.)*.017)*grain;
    base+=.018*sin(x*.125)*(1.-smoothstep(.21,1.,q))*(1.-smoothstep(8.,20.,pixel.x));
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
    base*=light;
    // Headlights take over as the sun goes.
    float beam=exp(-pow((x-steering*1.92)/(120.+230.*(1.-q)),2.))*smoothstep(1.02,.6,q)*smoothstep(.06,.3,q);
    base+=night*beam*vec3(.34,.29,.2)*(1.05+.3*grain2);
    base+=streak*vec3(.55,.8,1.);
    return mix(horizon,base,smoothstep(0.,.035,q));
}
void main(){
    if(vKind==2) { oColor=vec4(road(vLocal)*uMaterial.z,1.); return; }
    if(vKind==1) {
        vec2 uv=vLocal;
        if(vRegion.x==0&&vRegion.y==0) {
            float steer=vEffect.y-.5;
            uv.x += steer*(.42-uv.y)*.5;
            uv.y += steer*(uv.x-.5)*.3;
            if(any(lessThan(uv,vec2(0)))||any(greaterThan(uv,vec2(1)))) discard;
        }
        oColor=sampleSprite(uv);
    } else oColor=shape(vLocal);
}
