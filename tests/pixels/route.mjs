// A disposable game with five 2048² pages, for work on texture streaming.
// The pages come from artwork in this repository: two opaque scenes, a real
// transparent atlas, a page of soft-edged text and one mirrored scene.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { readGame } from "../../tools/export/project.mjs"
import { root } from "../../tools/pixels/build.mjs"

let pages
/** Six encoded pages. The last one is tiny. */
export const artwork = () => pages ??= paint()
async function paint() {
  const { createCanvas, loadImage } = createRequire(join(root,"tools/art/package.json"))("@napi-rs/canvas")
  async function page(file, mirror) {
    const canvas = createCanvas(2048,2048), g = canvas.getContext("2d")
    if (mirror) { g.translate(2048,0); g.scale(-1,1) }
    g.drawImage(await loadImage(join(root,file)),0,0,2048,2048)
    return canvas.encode("webp",90)
  }
  const text = createCanvas(2048,2048), g = text.getContext("2d")
  g.font = "36px sans-serif"
  for (let y=0; y<48; y++) {
    g.fillStyle = `hsl(${y*29} 80% 70%)`
    g.fillText("The quick brown fox jumps over the lazy dog. 0123456789 ".repeat(2),8,40+42*y)
  }
  const dot = createCanvas(8,8), d = dot.getContext("2d")
  d.fillStyle = "#e01810"
  d.fillRect(0,0,8,8)
  return Promise.all([page("examples/foxfire/assets/shrine.webp"),page("examples/driftline/assets/coast.webp"),
    page("examples/driftline/assets/atlas.png"),text.encode("webp",90),page("examples/driftline/assets/coast.webp",true),dot.encode("png")])
}

// With `heard` the world also mixes facts of a server into its state, so their order against the pictures shows.
function listen(source) {
  const edit = (from, to) => {
    if (!source.includes(from)) throw Error("The route has no "+from)
    source = source.replace(from,to)
  }
  edit("still: u32 = 0\n","still: u32 = 0, heard: u32 = 0,\n    server: rend.Server = rend.Server.new()\n")
  edit("    fn picture(","    fn server(mut w: Self, part: u32, mut words: [u32]) -> u32 { w.server.pass(part, mut words) }\n\n    fn picture(")
  edit("        w.tick += 1\n","        w.tick += 1\n        w.heard = (w.heard << 5 | w.heard >> 27) ^ w.server.fact(rend.facts.SIGNAL)[0] ^ w.arrivals << 16 ^ w.ready[0] << 8 ^ w.ready[1] << 12\n")
  return source
}

export async function routeGame(dir, residencyMiB, extra = {}, heard = false) {
  const pages = await artwork()
  const home = join(dir,"route-"+residencyMiB), files = pages.map((_,i) => i+1+(i === 5 ? ".png" : ".webp"))
  mkdirSync(join(home,"src"),{recursive:true})
  const source = readFileSync(join(root,"tests/pixels/route/route.blood"),"utf8")
  writeFileSync(join(home,"src/route.blood"),heard ? listen(source) : source)
  if (heard) writeFileSync(join(home,"page.mjs"),`export function connect({ facts }) { let n = 0; setInterval(() => facts.signal.set([++n]),16) }\n`)
  writeFileSync(join(home,"package.blood"),`Package { name: "route", caps: [], deps: [Dep { name: "rend" }] }\n`)
  files.forEach((name,i) => writeFileSync(join(home,name),pages[i]))
  writeFileSync(join(home,"export.json"),JSON.stringify({
    id:"games.test.route", title:"Route", display:"Route", description:"Walk between large pages.",
    renderer:"quads", width:640, height:360,
    pictures:{ places:2, files, blocks:true, bake:"smaller", mipFirst:true, ...(residencyMiB ? {residencyMiB} : {}), ...extra },
    keys:7, bindings:{ Space:1, KeyZ:2, KeyX:4 }, controls:{ primary:1 },
    policies:["walk"], metrics:{ stops:"last", arrivals:"sum" },
    ...(heard ? { messages:{ words:4, queue:8, continuous:true, adapter:"page.mjs", facts:{ signal:{ words:1 } } } } : {}),
    tape:{ magic:["RTE1"], extension:"route" },
  }))
  return readGame(home)
}
