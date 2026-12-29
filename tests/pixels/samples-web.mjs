// node tests/pixels/samples-web.mjs
// Close-ups of a game with its own material: they are that part of the whole picture, whatever was drawn before and however many are on their way.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadPlaywright, pictures } from "../../tools/pixels/pictures.mjs"
import { moth, tidy } from "./moth.mjs"
import { list, quad } from "./quads.mjs"

try {
  const width = 320, height = 180, project = moth(undefined, { width, height, presentation: { fragment: ["ripple.frag"] } })
  writeFileSync(join(project.home, "ripple.frag"), `vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    float at = 0.5 + 0.5 * sin(uv.x * 60.0 + uv.y * 25.0 + uTime * 2.0);
    return vec4(at, clamp(fwidth(at) * 4.0, 0.0, 1.0), uv.y, 1.0);
}
`)
  // The dark and its lights come from a small picture of their own. The last quad stays bright.
  const scene = clock => {
    const quads = [quad({ x: 160, y: 90, w: 320, h: 180, color: 0x304060ff }), quad({ x: 150, y: 80, w: 220, h: 120, kind: 128 }),
      quad({ x: 40 + clock, y: 60, w: 37, h: 21, turn: 5000, color: 0xe0a040ff }), quad({ x: 200, y: 150, w: 60, h: 11, color: 0x40ff80a0 })]
    return Buffer.from(list({ width, height, clock, dusk: 0x283048ff, lit: 3 }, quads, [quad({ x: 90, y: 70, w: 150, h: 110, kind: 3, color: 0xffe0b0ff })]).buffer)
  }
  const part = (data, across, { x, y, w, h }) => Buffer.concat(Array.from({ length: h }, (_, row) => data.subarray(((y + row) * across + x) * 4, ((y + row) * across + x + w) * 4)))
  const crop = { x: 61, y: 33, w: 90, h: 70 }, large = { x: 122, y: 66, w: 180, h: 140 }, frames = [10, 11, 11, 40].map(scene)
  const inOrder = draw => frames.reduce(async (list, frame) => [...await list, await draw(frame)], [])
  const together = draw => Promise.all(frames.map(draw))
  const [whole, near, twice, close] = await Promise.all([[undefined, inOrder], [{ ...crop, zoom: 1 }, together], [{ x: 0, y: 0, w: width, h: height, zoom: 2 }, together], [{ ...crop, zoom: 2 }, inOrder]]
    .map(([view, how]) => pictures(project, (present, card) => {
      assert.ok(card, "the graphics card has no name")
      return how(frame => present(frame, view))
    }, { card: true })))
  for (const i of frames.keys()) {
    assert.ok(near[i].equals(part(whole[i], width, crop)), `close-up ${i} is another picture`)
    assert.ok(close[i].equals(part(twice[i], 2 * width, large)), `large close-up ${i} is another picture`)
  }
  assert.ok(whole[1].equals(whole[2]) && !whole[0].equals(whole[1]) && !whole[2].equals(whole[3]))
  assert.ok(new Set(whole[0]).size > 100, "the scene is nearly empty")
  // One page may change between both. Evidence uses it without the card.
  await pictures(project, async present => {
    const corner = { x: 0, y: 0, w: 9, h: 9 }, [later, first, piece, small, again] = await Promise.all([present(frames[3]), present(frames[0]),
      present(frames[0], { ...crop, zoom: 1 }), present(frames[3], { ...corner, zoom: 1 }), present(frames[3])])
    assert.ok(piece.equals(part(first, width, crop)) && small.equals(part(later, width, corner)) && again.equals(later), "a close-up left something behind")
  })
  // A card that is gone reads as an empty picture. Nobody may take it for one of the game.
  const { chromium } = await loadPlaywright(), { launch } = chromium
  let browser
  chromium.launch = async (...how) => browser = await launch.apply(chromium, how)
  try {
    for (const view of [undefined, { ...crop, zoom: 1 }]) await pictures(project, async present => {
      await present(frames[0], view)
      await browser.contexts()[0].pages()[0].evaluate(() => document.querySelector("canvas").getContext("webgl2").getExtension("WEBGL_lose_context").loseContext())
      await assert.rejects(present(frames[3], view), /took the graphics card away/)
    })
  } finally { chromium.launch = launch }
  console.log("ok: close-ups in Chromium are that part of the whole picture, with light, one after the other and never without a card")
} finally { tidy() }
