import { constants } from "node:zlib"
import { pngRows } from "../export/resolver.mjs"
import { encodeRows } from "../lib/png.mjs"

// Use adaptive filters for painted RGBA atlases. Leave captures and
// regression fixtures on their original, cheaper encoding.
export function artPng({ width, height, data }) {
  const header = Buffer.alloc(8)
  header.writeUInt32LE(width, 0)
  header.writeUInt32LE(height, 4)
  const rows = pngRows(Buffer.concat([header, data]))
  return encodeRows(width, height, 4, rows, { level: 7, strategy: constants.Z_FILTERED })
}
