// Rebuild only the hanging bough, three crow poses and capital letters.
// Run node examples/foxfire/art.mjs to refresh the atlas and print Letters.
import { readFileSync, writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { stampLetters } from "../../tools/art/letters.mjs"
import { runArtBinary } from "../../tools/export/resolver.mjs"
import { artPng } from "../../tools/art/png.mjs"
import { decodePng } from "../../tools/lib/png.mjs"
import { artGenerator } from "../../tools/pixels/build.mjs"

export async function drawAtlas(atlas, bough) {
  if (atlas.width !== 1024 || atlas.height !== 512 || bough.width !== 342 || bough.height !== 190)
    throw Error("Expected a 1024×512 atlas and 342×190 bough")
  const data = runArtBinary(await artGenerator("foxfire"), [], Buffer.concat([atlas.data, bough.data]))
  if (data.length !== atlas.data.length) throw Error("Incomplete Foxfire atlas")
  const image = { width: atlas.width, height: atlas.height, data }
  const source = stampLetters(image, { x: 664, y: 0, w: 20, h: 27, columns: 18 })
  return { image, source }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = new URL("assets/atlas.png", import.meta.url)
  const atlas = decodePng(readFileSync(path))
  const bough = decodePng(readFileSync(new URL("assets/bough.png", import.meta.url)))
  const { image, source } = await drawAtlas(atlas, bough)
  writeFileSync(path, artPng(image))
  console.log(source)
}
