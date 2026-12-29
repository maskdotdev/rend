// node --test tests/shade/painter.mjs
// Draws tiny frames with tools/shade and compares exact pixels. chromium.mjs compares the same scenes with a browser.
import assert from "node:assert/strict"
import test from "node:test"
import { deflateSync, crc32 } from "node:zlib"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { painter, Refused } from "../../tools/shade/painter.mjs"
import { sineNoise } from "../../tools/pixels/packet-art.mjs"
import { clipBlock, everything, frameOf, material, noise, painting, pairs, programs, staged } from "./scenes.mjs"

const W = 8, H = 6, plain = pairs().plain.fragment
/** Draws packets on 8 x 6 pixels and returns a reader of [r, g, b]. */
async function draw(packets, { fragment = plain, tick = 0, ...more } = {}) {
  const pixels = (await painter({ width: W, height: H, vertex: staged(W, H), fragment, ...more }))(frameOf(W, H, tick, packets))
  assert.ok(pixels.every((value, i) => i % 4 < 3 || value === 255), "a frame has no clear pixels")
  return (x, y) => [...pixels.subarray(4 * (y * W + x), 4 * (y * W + x) + 3)]
}
const picture = (width, height, ...pixels) => ({ width, height, data: Buffer.from(pixels.flat()) })
const program = (main, more = "") => material(`${more}\nvoid main(){ vec3 c=vec3(0.); ${main} oColor=vec4(c,1.); }`)
const grays = values => values.map(value => [value, value, value])

test("a solid covers its pixels and nothing else, and what is outside is clipped", async () => {
  const at = await draw([{ x: 2, y: 1, w: 3, h: 2, color: 0x102030ff }, { x: -5, y: -3, w: 6, h: 4, color: 0xff0000ff }, { x: 7, y: 5, w: 4000, h: 4000, color: 0x00ff00ff }, { x: 100, y: 0, w: 5, h: 5 }])
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inside = x >= 2 && x < 5 && y >= 1 && y < 3
    assert.deepEqual(at(x, y), inside ? [16, 32, 48] : x + y === 0 ? [255, 0, 0] : x === 7 && y === 5 ? [0, 255, 0] : [0, 0, 0], `${x}, ${y}`)
  }
})

test("packets blend in order with straight alpha and round after each one", async () => {
  const red = { color: 0xff000080 }, blue = { color: 0x0000ff80 }
  assert.deepEqual((await draw([red, blue]))(0, 0), [64, 0, 128])
  assert.deepEqual((await draw([blue, red]))(0, 0), [128, 0, 64])
  assert.deepEqual((await draw([{ color: 0xffffffff }, { color: 0x00000033 }]))(3, 3), [204, 204, 204])
})

test("a sprite reads its own texels, weighs them by cover and never reads its neighbors", async () => {
  const atlas = picture(4, 2, [9, 9, 9, 255], [200, 0, 0, 255], [0, 200, 0, 255], [9, 9, 9, 255], [9, 9, 9, 255], [0, 0, 200, 255], [77, 77, 77, 0], [9, 9, 9, 255])
  const exact = await draw([{ kind: 1, x: 1, y: 1, w: 2, h: 2, from: [1, 0, 2, 2] }], { atlas })
  assert.deepEqual([exact(1, 1), exact(2, 1), exact(1, 2), exact(2, 2), exact(0, 1), exact(3, 1)], [[200, 0, 0], [0, 200, 0], [0, 0, 200], [0, 0, 0], [0, 0, 0], [0, 0, 0]])
  // Four times as large, the corners are still pure and the gray under the clear texel never shows.
  const large = await draw([{ kind: 1, x: 0, y: 0, w: 8, h: 6, from: [1, 0, 2, 2] }], { atlas })
  assert.deepEqual([large(0, 0), large(7, 0), large(0, 5)], [[200, 0, 0], [0, 200, 0], [0, 0, 200]])
  const mirrored = await draw([{ kind: 1, x: 1, y: 1, w: 2, h: 2, from: [1, 0, 2, 2], extra: 1000 }], { atlas })
  assert.deepEqual([mirrored(1, 1), mirrored(2, 1)], [[0, 200, 0], [200, 0, 0]])
  const tinted = await draw([{ kind: 1, x: 0, y: 0, w: 1, h: 1, from: [1, 0, 1, 1], color: 0x80ffffff, effect: 500 }], { atlas })
  assert.deepEqual(tinted(0, 0), [178, 128, 128])
  // A region at the last texel stops at the edge of the atlas.
  assert.deepEqual((await draw([{ kind: 1, x: 0, y: 0, w: 8, h: 6, from: [3, 1, 1, 1] }], { atlas }))(7, 5), [9, 9, 9])
})

test("the backdrop, glow, ring and ellipse have their shapes", async () => {
  const lake = picture(2, 1, [10, 20, 30, 255], [40, 50, 60, 255]), back = await draw([{ kind: 2 }], { lake })
  assert.deepEqual([back(0, 0), back(3, 5), back(4, 0), back(7, 5)], [[10, 20, 30], [10, 20, 30], [40, 50, 60], [40, 50, 60]])
  assert.deepEqual((await draw([{ kind: 2 }]))(4, 4), [0, 0, 0], "a missing picture is black, as in WebGL")
  const value = (kind, x, y, more) => draw([{ kind, x: 0, y: 0, w: 6, h: 6, ...more }]).then(at => at(x, y)[0])
  const r2 = 2 * (1 / 6) ** 2, r = (x, y) => Math.hypot((x + .5) / 3 - 1, (y + .5) / 3 - 1)
  assert.equal(await value(3, 2, 2, { color: 0x800000ff }), Math.round(128 * 1.1 * (1 - r2) ** 3))
  assert.deepEqual([await value(5, 2, 2), await value(5, 0, 0), await value(5, 1, 0)], [255, 0, Math.round(255 * (1 - r(1, 0)) * 3)])
  assert.equal(await value(4, 2, 2, { effect: 100 }), 0, "a ring is empty inside")
  assert.ok(await value(4, 0, 2, { effect: 300 }) > 100)
})

test("time comes from the tick and the size from the frame", async () => {
  const at = async tick => (await draw([{}], { tick, fragment: program("c=vec3(fract(uTime));") }))(0, 0)
  assert.deepEqual([await at(0), await at(15), await at(30), await at(75)], grays([0, 64, 128, 64]))
  const sized = [{ file: "size.vert", text: staged(W, H)[0].text.replace("in uvec4 aRect;", "#define SIZED 1\n#ifdef SIZED\nuniform vec2 uStage;\n#else\nnothing\n#endif\nin uvec4 aRect;").replace("stage.x / 4.0", "stage.x / uStage.x * 2.0") }]
  assert.deepEqual((await draw([{ x: 4, w: 4 }], { vertex: sized }))(4, 0), [255, 255, 255])
  assert.deepEqual((await draw([{ x: 4, w: 4 }], { vertex: sized }))(3, 0), [0, 0, 0])
  const corner = await draw([{}], { fragment: program("c=vec3(gl_FragCoord.xy,0.)/10.;") })
  assert.deepEqual([corner(0, 5), corner(7, 0)], [[13, 13, 0], [191, 140, 0]], "gl_FragCoord counts from the bottom left")
})

test("a smooth picture is read between its texels", async () => {
  const lake = picture(2, 1, [0, 0, 0, 255], [200, 200, 200, 255]), at = await draw([{ kind: 2 }], { lake, smooth: true })
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(x => at(x, 0)[0]), [0, 0, 25, 75, 125, 175, 200, 200])
})

test("sines, powers and logarithms are as good as 32 bits allow", async () => {
  // Each pixel packs the number into three bytes, so nothing is lost to the picture.
  const exact = async (text, from, to, truth, allowed) => {
    const width = 512, fragment = program(`float x=mix(${from.toFixed(4)},${to.toFixed(4)},vLocal.x); uint b=floatBitsToUint(${text}); c=vec3(uvec3(b>>24u,b>>16u,b>>8u)&255u)/255.;`)
    const pixels = (await painter({ width, height: 2, vertex: staged(width, 2), fragment }))(frameOf(width, 2, 0, [{}])), view = new DataView(new ArrayBuffer(4))
    for (let i = 0; i < width; i++) {
      view.setUint32(0, pixels[4 * i] << 24 | pixels[4 * i + 1] << 16 | pixels[4 * i + 2] << 8 | 128)
      const x = Math.fround(from + (to - from) * (i + .5) / width), want = truth(x), got = view.getFloat32(0)
      assert.ok(Math.abs(got - want) <= allowed * Math.max(1, Math.abs(want)), `${text} at ${x} is ${got} and not ${want}`)
    }
  }
  await exact("sin(x)", -20, 20, Math.sin, 4e-5)
  await exact("cos(x)", -20, 20, Math.cos, 4e-5)
  await exact("exp(x)", -20, 20, Math.exp, 5e-5)
  await exact("exp2(x)", -20, 20, x => 2 ** x, 5e-5)
  await exact("log(x)", 0.001, 50, Math.log, 4e-5)
  await exact("pow(x,2.2)", 0, 9, x => x ** 2.2, 6e-5)
  await exact("pow(x,2.)", -5, 5, x => x * x, 4e-5) // road.frag does this
  await exact("atan(x)", -9, 9, Math.atan, 4e-5)
  await exact("atan(x,-2.)", -9, 9, x => Math.atan2(x, -2), 4e-5)
  await exact("acos(x)", -1, 1, Math.acos, 4e-5)
})

test("each lane goes its own way", async () => {
  const at = await draw([{}], { fragment: program("int x=int(gl_FragCoord.x),n=0; for(int i=0;i<20;i++){ if(i==x*2) break; if(i%2==1) continue; n+=f(i,x); } c=vec3(float(n)/255.);", "int f(int i,int x){ if(i>x) return 1; return 10; }") })
  const want = x => { let n = 0; for (let i = 0; i < 20; i++) { if (i === x * 2) break; if (i % 2) continue; n += i > x ? 1 : 10 } return n }
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(x => at(x, 0)[0]), [0, 1, 2, 3, 4, 5, 6, 7].map(want))
  const gone = await draw([{ color: 0x646464ff }, { x: 0, w: 4 }], { fragment: program("if(vKind==0&&vColor.r==1.&&gl_FragCoord.x<2.) discard; c=vColor.rgb;") })
  assert.deepEqual([gone(1, 1), gone(2, 1), gone(5, 1)], grays([100, 255, 100]))
})

test("a square of pixels shares one difference each way", async () => {
  // The square of a pixel starts at an even x and, counted from the bottom, an even y.
  const at = await draw([{}], { fragment: program("vec2 p=floor(gl_FragCoord.xy); float v=p.x*p.y+p.x; c=vec3(dFdx(v),dFdy(v),fwidth(v))*10./255.;") })
  assert.deepEqual([at(0, 5), at(1, 4)], [[10, 0, 10], [10, 0, 10]])
  assert.deepEqual([at(4, 3), at(5, 2)], [[30, 40, 70], [30, 40, 70]])
})

test("some columns and rows are drawn exactly as in the whole picture", async () => {
  const lake = painting(300, 200), atlas = painting(128, 96, true), spots = { xs: [0, 1, 7, 100, 101, 318], ys: [179, 3, 50, 51] }
  for (const [name, pair] of Object.entries(pairs())) {
    const setup = { width: 320, height: 180, ...pair, vertex: pair.vertex[0].file === "engine/shaders/stage.vert" ? staged(320, 180) : pair.vertex, lake, atlas }, frame = everything(320, 180, 90)
    const whole = (await painter(setup))(frame), some = (await painter({ ...setup, spots }))(frame)
    for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) {
      const at = 4 * (y * 320 + x), wanted = spots.xs.includes(x) && spots.ys.includes(y)
      assert.equal(some.readUInt32LE(at), wanted ? whole.readUInt32LE(at) : 0, `${name} ${x}, ${y}`)
    }
  }
})

test("what cannot be drawn faithfully is refused with its line", async () => {
  const wrong = async (text, message) => assert.rejects(painter({ width: W, height: H, vertex: staged(W, H), fragment: material(text) }), error => {
    assert.ok(error instanceof Refused, error.stack)
    assert.match(error.message, message)
    return true
  }, text)
  const inside = (text, message) => wrong(`void main(){\n${text}\noColor=vec4(1.); }`, RegExp("^test\\.frag:5: " + message))
  await inside("struct A { float b; } a;", "Rend cannot draw structs outside a browser")
  await inside("switch(vKind){}", "Rend cannot draw switch")
  await inside("mat2x3 m;", "Rend cannot draw mat2x3")
  await inside("vec4 a=textureGrad(uLake,vLocal,vLocal,vLocal);", "Rend cannot draw textureGrad")
  await inside("vec4 a=textureLod(uLake,vLocal,1.);", "the pictures have no level but 0")
  await inside("float a=sinh(1.);", "Rend cannot draw sinh")
  await inside("float a=nothing(1.);", "no function here is called nothing")
  await inside("float a=1;", "a is float and cannot hold int")
  await inside("float a=1.*2;", "'\\*' does not take float and int. Convert one of them")
  await inside("float a=b;", "nothing here is called b")
  await inside("float a=1.,b=(a=2.);", "an assignment inside an expression")
  await inside("vColor.x=1.;", "vColor cannot be changed")
  await inside("float a=vLocal.z;", "vec2 has no .z")
  await inside("vec2 a=vLocal; a.xx=a;", "the same part is assigned twice")
  await inside("float a[2]; a[2]=1.;", "2 is outside float\\[2\\]")
  await inside("#if 1", "Rend cannot draw '#if 1'")
  await inside("#define f(x) x", "Rend cannot draw '#define f\\(x\\) x'")
  await inside("#ifdef A", "this has no #endif")
  await wrong("float a;\nvoid main(){ oColor=vec4(1.); }", /^test\.frag:4: Rend cannot draw a variable outside every function, such as a/)
  await wrong(clipBlock, /^test\.frag:4: Rend cannot draw layout/)
  await wrong("uniform float uSpeed;\nvoid main(){ oColor=vec4(uSpeed); }", /^test\.frag:4: the host has no uniform called uSpeed/)
  await wrong("bool f(out float a){ a=1.; return true; }\nvoid main(){ float a; if(f(a)||f(a)) oColor=vec4(a); }", /^test\.frag:5: f changes something/)
  await wrong("float f(float x){ return f(x); }\nvoid main(){ oColor=vec4(f(1.)); }", /^test\.frag:4: no function here is called f|f calls itself/)
  await wrong("void main(){ oColor=vec4(1.);", /a '}' is missing/)
  await wrong("", /there is no void main\(\)/)
  // Only drawing shows that a loop never ends.
  const forever = await painter({ width: W, height: H, vertex: staged(W, H), fragment: material("void main(){\nfloat a=0.;\nwhile(a<1.) a*=.5;\noColor=vec4(a); }") })
  assert.throws(() => forever(frameOf(W, H, 0, [{}])), /^Error: test\.frag:6: this loop turns more than 65,536 times/)
  const drawn = await painter({ width: W, height: H, vertex: staged(W, H), fragment: plain })
  for (const broken of [new Uint32Array(40), frameOf(W, H, 0, [{}]).subarray(0, 45)]) assert.throws(() => drawn(broken), /no valid frame/)
})

test("the noise of the documentation follows from whole numbers alone", async () => {
  const want = (x, y) => {
    let n = Math.imul(x, 1597334677) ^ Math.imul(y, 3812015801)
    n = Math.imul(n ^ n >>> 15, 2246822519)
    return ((n ^ n >>> 13) >>> 8) / 2 ** 24
  }
  const at = await draw([{}], { fragment: program("c=vec3(noise(uvec2(gl_FragCoord.xy)+uvec2(7u,4000000000u)));", noise) })
  const seen = new Set()
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const gray = Math.round(255 * want(x + 7, H - 1 - y + 4000000000))
    assert.deepEqual(at(x, y), [gray, gray, gray], `${x},${y}`)
    seen.add(gray)
  }
  assert.ok(seen.size > 35, "48 cells hardly differ")
})

test("noise from a sine is named with its line", () => {
  const usual = `float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}
// fract(sin(x) * 43758.5) in a comment
/* and one
   fract(sin(x) * 43758.5) */ vec2 two(vec2 p) { return fract( sin (vec2(dot(p, p), p.x))
    * 1e4); }
float wave(float x) { return fract(sin(x) * 2.0) + fract(sin(x)) + sin(fract(x)) * 500.0; }
`
  assert.deepEqual(sineNoise(usual), [2, 6])
  assert.deepEqual(sineNoise(usual.replaceAll("\n", "\r\n")), [2, 6])
  assert.deepEqual(sineNoise("fract(sin(x"), [])
  for (const pair of Object.values(pairs())) for (const { file, text } of pair.fragment) assert.deepEqual(sineNoise(text), [], file)
})

test("every small program and shader pair compiles", async () => {
  for (const fragment of Object.values(programs)) await painter({ width: W, height: H, vertex: staged(W, H), fragment })
  for (const pair of Object.values(pairs())) await painter({ width: 960, height: 540, ...pair })
})

test("a PNG comes back as it was, whatever its filters and kind", () => {
  const { width, height, data } = painting(37, 21, true)
  assert.deepEqual(decodePng(encodePng({ width, height, data })), { width, height, data })
  // The same picture with each of the five filters in turn.
  const chunk = (type, body) => { const all = Buffer.alloc(body.length + 12); all.writeUInt32BE(body.length); all.write(type, 4, "latin1"); body.copy(all, 8); all.writeUInt32BE(crc32(all.subarray(4, body.length + 8)), body.length + 8); return all }
  const file = (head, raw, ...more) => Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", Buffer.from([0, 0, 0, head[0], 0, 0, 0, head[1], head[2], head[3], 0, 0, head[4] ?? 0])), ...more, chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))])
  const rows = Array.from({ length: height }, (_, y) => {
    const row = Buffer.alloc(4 * width + 1), at = (x, y) => x < 0 || y < 0 ? 0 : data[4 * width * y + x], kind = y % 5
    row[0] = kind
    for (let x = 0; x < 4 * width; x++) {
      const a = at(x - 4, y) * (x > 3), b = at(x, y - 1), c = at(x - 4, y - 1) * (x > 3), p = a + b - c
      const near = [a, b, c].reduce((best, one) => Math.abs(p - one) < Math.abs(p - best) ? one : best)
      row[x + 1] = at(x, y) - [0, a, b, a + b >> 1, near][kind]
    }
    return row
  })
  assert.deepEqual(decodePng(file([width, height, 8, 6], Buffer.concat(rows))).data, data)
  const palette = file([3, 1, 2, 3], Buffer.from([0, 0b00011000]), chunk("PLTE", Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9])), chunk("tRNS", Buffer.from([255, 9])))
  assert.deepEqual([...decodePng(palette).data], [1, 2, 3, 255, 4, 5, 6, 9, 7, 8, 9, 255])
  assert.deepEqual([...decodePng(file([1, 1, 8, 0], Buffer.from([0, 50]))).data], [50, 50, 50, 255])
  assert.throws(() => decodePng(file([1, 1, 8, 0, 1], Buffer.from([0, 50])), "It"), /It must have 8 bits a channel and no interlacing/)
  const cut = encodePng({ width, height, data })
  cut[60] ^= 1
  assert.throws(() => decodePng(cut), /damaged/)
})
