// Rebuild only the hanging bough, three crow poses and capital letters.
import { stampLetters } from "../../tools/art/letters.mjs"
import { artGenerator, runArtBinary } from "../../tools/export/resolver.mjs"

export async function drawAtlas(atlas, bough) {
  if (atlas.width !== 1024 || atlas.height !== 512 || bough.width !== 342 || bough.height !== 190)
    throw Error("Expected a 1024×512 atlas and 342×190 bough")
  const data = runArtBinary(await artGenerator("foxfire"), [], Buffer.concat([atlas.data, bough.data]))
  if (data.length !== atlas.data.length) throw Error("Incomplete Foxfire atlas")
  const image = { width: atlas.width, height: atlas.height, data }
  const source = stampLetters(image, { x: 664, y: 0, w: 20, h: 27, columns: 18 })
  return { image, source }
}
