// A disposable Foxfire that runs through streamed scenery. Every 2.5 seconds
// the fox comes into another of five 2048² pages while the next one loads.
// The rules, the pilot and the artwork are those of the real game.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readGame } from "../../tools/export/project.mjs"
import { playtest } from "../../tools/pixels/agent.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { artwork } from "./route.mjs"

export const ROOM = 150 // ticks

function edit(file, ...pairs) {
  let text = readFileSync(file,"utf8")
  for (const [from,to] of pairs) {
    if (text.split(from).length !== 2) throw Error(`Foxfire changed. ${file} has no single ${from}`)
    text = text.replace(from,to)
  }
  writeFileSync(file,text)
}

export async function foxfireGame(dir, residencyMiB) {
  const home = join(dir,"foxfire-"+residencyMiB), pages = await artwork()
  cpSync(join(root,"examples/foxfire"),home,{ recursive:true })
  // A package outside the catalog needs a name of its own.
  for (const test of ["trail_tests","world_tests"]) rmSync(join(home,"src",test+".blood"))
  writeFileSync(join(home,"package.blood"),`Package { name: "rooms", caps: [], deps: [Dep { name: "rend" }] }\n`)
  for (const file of ["trail","scene"]) edit(join(home,"src",file+".blood"),["namespace foxfire\n","namespace rooms\n"])
  edit(join(home,"src/trail.blood"),
    ["fizzle: u32 = 0, pinned: u32 = 0\n","fizzle: u32 = 0, pinned: u32 = 0,\n    ready: [u32; 2] = [0; 2]\n"],
    ["    fn keep(from: Self, mut to: Self) { to = from }\n",`    fn keep(from: Self, mut to: Self) { to = from }
    // The room in view and the next one take turns in two places.
    fn picture(w: Self, place: u32) -> u32 { (w.tick / ${ROOM} + (w.tick / ${ROOM} + place) % 2) % 5 + 1 }
    fn loaded(mut w: Self, place: u32, file: u32) { w.ready[place.to_u64()] = file }
`],
    ["        w.events = [0; 2]\n        press(","        w.events = [0; 2]\n        if w.tick % ${ROOM} == ${LAST} { w.ready[(w.tick / ${ROOM} % 2).to_u64()] = 0 }\n        press(".replaceAll("${ROOM}",ROOM).replace("${LAST}",ROOM-1)])
  edit(join(home,"src/scene.blood"),
    ["    c.backdrop(rend.area(-33 + rend.orbit(d / 55, 33).1 + jolt / 2, -9 + drop / 2, 1026, 560), light)\n",`    let place = w.tick / ${ROOM} % 2
    if w.ready[place.to_u64()] == 0 { c.solid(rend.area(0, 0, 960, 540), 0x101820ff) }
    else {
        c.page(place + 1)
        c.sprite(rend.area(-33 + rend.orbit(d / 55, 33).1 + jolt / 2, -9 + drop / 2, 1026, 560), rend.Rect { x: 0, y: 460, w: 2048, h: 1118 }, light)
        c.page(0)
    }
`])
  const manifest = join(home,"export.json"), config = JSON.parse(readFileSync(manifest))
  delete config.downloadLimit
  delete config.tape.retired
  Object.assign(config,{ id:"games.test.foxfire", title:"FoxfireRooms", display:"FoxfireRooms", renderer:"quads", presentation:{ atlas:"assets/atlas.png" },
    save:{ mac:"FoxfireRooms", web:"rend.foxfirerooms.best" }, tape:{ ...config.tape, magic:["FXR1"], extension:"fxr" },
    pictures:{ places:2, files:pages.slice(0,5).map((_,i) => i+1+".webp"), blocks:true, bake:"smaller", mipFirst:true, residencyMiB } })
  writeFileSync(manifest,JSON.stringify(config))
  pages.slice(0,5).forEach((page,i) => writeFileSync(join(home,i+1+".webp"),page))
  return readGame(home)
}

/** The first twenty seconds of the pilot, with every arrival as soon as the headless world can take it. */
export async function pilot(game) {
  const world = await machine(game), run = playtest(world,{ seed:3, limit:1200 })
  return { world, ...run }
}
