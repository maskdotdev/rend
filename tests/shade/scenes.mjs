// What the tests of tools/shade draw: invented pictures, frames with every kind of packet and small materials.
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { building } from "../../tools/export/resolver.mjs"
import { shaderParts } from "../../tools/pixels/packet-art.mjs"

const read = file => ({ file, text: readFileSync(fileURLToPath(new URL("../../" + file, import.meta.url)), "utf8") })
// Only the vertex shader of the quad list can ask the host for a block.
export const clipBlock = "layout(std140) uniform Clips { uvec4 uBoxes[255]; };"
export const stage = [read("engine/shaders/stage.vert")]

/** What quads.vert and quads.frag get from their host. */
export const QUADS = { attributes: { aPlace: "uvec4", aStyle: "uvec4" }, uniforms: { uStage: "vec2", uScreen: "vec2", uTime: "float" }, samplers: ["uAtlas", "uBack"] }
/** A vertex and a fragment shader in Metal's language, translated by metal.blood like those of a Mac app. */
export const metalShaders = job => building("metal-shaders", [], job)
/** The same for the shaders of an opened block of artwork. `files` names them for errors. */
export const metal = ({ vertex, fragment, atlas = [] }, files) => metalShaders({ ...QUADS, clips: true,
  vertex: shaderParts(vertex.toString(), [files.vertex]), fragment: shaderParts(fragment.toString(), files.fragment),
  samplers: [...QUADS.samplers, ...atlas.slice(1).map((_, i) => "uPage" + (i + 1))] })

/** stage.vert for another size than 960 x 540. The two numbers are half of each side. */
export const staged = (width, height) => [{ file: stage[0].file, text: stage[0].text.replace("480.0", (width / 2).toFixed(1)).replace("270.0", (height / 2).toFixed(1)) }]

/** An opaque or, with `holes`, partly clear picture whose texels all differ from their neighbors. */
export function painting(width, height, holes) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const ink = Math.imul(x * 73856093 ^ y * 19349663, 0x9e3779b1) >>> 0
    data.set([ink & 255, 255 * x / width, ink >>> 8 & 255, holes ? [0, 255, 255, ink >>> 24][ink >>> 16 & 3] : 255], 4 * (y * width + x))
  }
  return { width, height, data }
}

/** The words of a frame. Each packet names what differs from an empty one. */
export function frameOf(width, height, tick, packets) {
  const words = new Uint32Array(40 + 12 * packets.length)
  words.set([4, tick]); words[32] = packets.length; words[36] = width; words[37] = height
  packets.forEach(({ kind = 0, x = 0, y = 0, w = width, h = height, from = [0, 0, 0, 0], color = 0xffffffff, effect = 0, extra = 0 }, i) =>
    words.set([kind, x + 4096, y + 4096, w, h, ...from, color, effect, extra], 40 + 12 * i))
  return words
}

/** Every kind of packet, small and large, over the edges, turned in size and half clear. */
export const everything = (width, height, tick) => frameOf(width, height, tick, [
  { kind: 2, color: 0xffffffff, effect: 300, extra: 700 },
  { kind: 0, x: 10, y: 10, w: 90, h: 40, color: 0x20c04080 }, { kind: 0, x: -20, y: height - 30, w: 60, h: 80, color: 0xffb070ff },
  { kind: 1, x: 40, y: 60, w: 64, h: 64, from: [0, 0, 64, 64] }, { kind: 1, x: 130, y: 50, w: 200, h: 120, from: [8, 8, 40, 24], color: 0xff80c0c0, effect: 250 },
  { kind: 1, x: 350, y: 90, w: 21, h: 13, from: [0, 0, 128, 96], extra: 1000 }, { kind: 1, x: width - 40, y: 20, w: 90, h: 70, from: [70, 10, 30, 30], extra: 500 },
  { kind: 1, x: 220, y: 200, w: 90, h: 60, from: [100, 60, 28, 36], extra: 250 },
  { kind: 3, x: 200, y: 150, w: 160, h: 90, color: 0x40e0ffff }, { kind: 3, x: -50, y: -50, w: 120, h: 120, color: 0xffd27a80 },
  { kind: 4, x: 60, y: 170, w: 100, h: 70, color: 0xff4040ff, effect: 200 }, { kind: 4, x: 300, y: 30, w: 31, h: 31, color: 0xffffffff, effect: 1000 },
  { kind: 5, x: 250, y: 100, w: 70, h: 33, color: 0x80ff80c0 }, { kind: 5, x: width - 25, y: height - 25, w: 50, h: 50, color: 0x000000ff },
])

/** The shader pairs in this repository, with whether the lake is read smoothly, as renderer.mjs does for uStage. */
export function pairs() {
  const shared = [read("engine/shaders/draw.frag")], fractara = "examples/fractara/shaders/stage"
  return {
    plain: { vertex: stage, fragment: [...shared, read("engine/shaders/plain.frag")] },
    driftline: { vertex: stage, fragment: [...shared, read("examples/driftline/road.frag")] },
    foxfire: { vertex: stage, fragment: [...shared, read("examples/foxfire/forest.frag")] },
    stage: { vertex: stage, fragment: [read("engine/shaders/stage.frag")], material: [1, 1.2, 0.9, 0.4] },
    sprites: { vertex: [read("engine/shaders/sprites.vert")], fragment: [read("engine/shaders/sprites.frag")] },
    fractara: { vertex: [read(fractara + ".vert")], fragment: [read(fractara + ".frag")], material: [1, 1.1, 1, 0.2], smooth: true },
  }
}

const head = "uniform sampler2D uLake; uniform sampler2D uAtlas; uniform float uTime; uniform vec4 uMaterial;\nin vec2 vLocal; in vec2 vTexel; flat in int vKind; flat in vec4 vColor;\nout vec4 oColor;\n"
/** A material of its own for a test. Its first line is line 4. */
export const material = text => [{ file: "test.frag", text: head + text }]

/** The noise that docs/drawing.md gives to games. */
export const noise = read("docs/drawing.md").text.match(/^float noise\([^]*?^}$/m)[0]

/** One small material for each part of the language that lanes could get wrong. `p` runs from 0 to 8 over the picture. */
export const programs = Object.fromEntries(Object.entries({
  returns: ["vec3 f(vec2 p){ if(p.x<2.) return vec3(1.,0.,0.); if(p.y<3.){ if(p.x>5.) return vec3(0.,1.,0.); p.x+=1.; } return vec3(fract(p),.5); }", "c=f(p);"],
  loops: ["", "for(int i=0;i<12;i++){ if(float(i)>p.x*1.4) break; if((i&1)==1) continue; c.x+=.12; c.y+=float(i)*.01; } int n=0; while(n<int(p.y)) { n++; c.z+=.1; }"],
  nested: ["float f(vec2 p){ for(int i=0;i<5;i++) for(int j=0;j<5;j++){ if(i*j>int(p.x*p.y*.3)) return float(i*5+j)/25.; if(j>i) break; } return 0.; }", "c=vec3(f(p),f(p.yx),f(p*2.));"],
  outs: ["void f(inout float a,out vec2 b,float d){ if(d>4.){ b=vec2(1.,0.); return; } a+=.5; b=vec2(d/8.,a); }", "float a=p.y/16.; vec2 b; f(a,b,p.x); c=vec3(a,b);"],
  swizzles: ["", "vec4 v=vec4(p,p*.5)/8.; v.xy=v.yx; v.zw+=v.xy*.2; v.wx*=vec2(.5,2.); c=v.wzx; c.r=c.b; vec3 k=vec3(0.); k[1]=.4; k[int(p.x)%3]=.9; c=mix(c,k,.5);"],
  integers: ["", "int a=int(p.x*4.)-16, b=int(p.y)-4; uint u=uint(p.x*31.)*2654435761u; c=vec3(float((a/3+8)&15)/15.,float(u>>24u)/255.,float((abs(a)%5+4)*(b<0?1:2))/18.); if(b!=0) c.x+=float(a/b)*.02; c.z+=float(1<<(int(p.y)&3))*.01+float(-9>>1)*.001;"],
  noise: [noise, "c=vec3(noise(uvec2(p*4.)),noise(uvec2(p.yx*9.)+4000000000u),noise(uvec2(p.x*200.,0.)));"],
  choices: ["float g(float x){ float s=0.; for(int i=0;i<4;i++) if(x>float(i)) s+=.2; return s; }", "c.x=p.x>4.?g(p.y):g(p.x); bool t=p.x>2.&&g(p.y)>.3||p.y<1.; c.y=t?.8:.1; c.z=(p.x>4.^^p.y>4.)?.7:.2; if(!t) c=c.zyx; else if(p.x<3.) c.xy=vec2(.3);"],
  arrays: ["", "const vec3 k[4]=vec3[4](vec3(1.,0.,0.),vec3(0.,1.,0.),vec3(0.,0.,1.),vec3(1.)); float w[3]; for(int i=0;i<w.length();i++) w[i]=float(i)*.3; w[int(p.y)%3]+=.2; c=k[int(p.x*.5)]*w[int(p.x)%3]+w[1]*.3;"],
  matrices: ["", "mat2 m=mat2(cos(p.x),sin(p.x),-sin(p.x),cos(p.x)); vec2 v=m*(p/8.-.5), t=(p/8.-.5)*m; mat3 k=mat3(1.); k[1]=vec3(.2,.5,p.y/8.); c=k*vec3(v+.5,.5)*.6+vec3(t,0.)*.2; mat2 q=m*m*.5; c.x+=q[0].y*.2;"],
  slopes: ["", "vec2 e=fwidth(p*p); c=vec3(e*4.,abs(dFdx(p.x*p.y))*6.); float r=length(p-4.); c.z+=smoothstep(fwidth(r),0.,abs(r-2.)); c.x+=dFdy(p.y)*8.;"],
  discards: ["void f(vec2 p){ if(fract(p.x*.5)<.4) discard; }", "f(p); if(p.y>6.) discard; c=vec3(p/8.,1.);"],
  curves: ["", "float x=p.x-4., y=p.y*.5; if(y<1.) c=vec3(sin(x*3.),cos(x*3.),tan(x*.3))*.5+.5; else if(y<2.) c=vec3(exp(x*.4)*.2,exp2(x*.5)*.25,log(p.x+.1)*.2+.5); else if(y<3.) c=vec3(pow(p.x*.12,2.5),atan(x,y-2.5)*.15+.5,atan(x)*.3+.5); else c=vec3(asin(x*.25)*.3+.5,acos(x*.25)*.3,sqrt(p.x)*.3);"],
  common: ["", "c=vec3(mod(p.x-4.,1.5)*.5,sign(p.x-4.)*.4+.5,round(p.y)*.1); if(p.x>4.) c=clamp(reflect(vec3(p*.1,.3),normalize(vec3(1.,1.,p.x))),0.,1.); if(p.y>6.) c=cross(vec3(p.x*.1,.5,.2),vec3(.1,p.y*.1,1.)); c.y+=distance(p,vec2(4.))*.02+dot(p,vec2(.01)); if(any(greaterThan(p,vec2(7.)))) c=vec3(lessThan(p.xyx,vec3(7.5))); c=mix(c,c.zxy,bvec3(p.x<1.,true,p.y<1.));"],
  pictures: ["vec4 f(sampler2D s,vec2 q){ return texture(s,q); }", "c=p.x<4.?f(uLake,p*.3-.4).rgb:f(uAtlas,p*.2).rgb; if(p.y>4.) c=texelFetch(uAtlas,ivec2(p*8.),0).rgb*float(textureSize(uAtlas,0).x)/128.;"],
}).map(([name, [more, main]]) => [name, material(`${more}\nvoid main(){ vec2 p=vLocal*8.; vec3 c=vec3(0.); ${main} oColor=vec4(c,vKind==0?1.:.75); }`)]))

/** A material for quads with time, the background and the difference to neighboring pixels. */
export const water = `const vec3 DEEP = vec3(0.1, 0.3, 0.5);
float wave(float x) { return 0.5 + 0.5 * sin(x * 40.0 + uTime * 2.0); }
vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    float at = wave(uv.x + uv.y * effects.x), edge = clamp(abs(dFdx(at)) + abs(dFdy(uv.y)) * 9.0, 0.0, 1.0);
    vec3 color = which == 0 ? DEEP * at : textureLod(uBack, uv + vec2(at * 0.05, 0.0), 0.0).rgb;
    color += vec3(uvec3(data >> 24u, data >> 16u, data >> 8u) & 255u) / 255.0 * edge;
    return vec4(color, 1.0) * (1.0 - effects.y);
}
`
