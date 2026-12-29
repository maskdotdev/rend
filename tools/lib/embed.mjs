import { inflateSync } from "node:zlib"
import { unpack } from "../../platform/web/unpack.mjs"

/** The bytes in an element of a page, with up to five zeros after them. */
export const embedded = text => Buffer.from(unpack(text, Math.floor(Buffer.byteLength(text) / 7) * 6))

/** The program of a page, read without running anything. Pages built before 29 December 2026 have it as base64. */
export function pageHost(page) {
  const text = page.match(/id="host">([^<]*)</)?.[1]
  if (text) return inflateSync(embedded(text)).toString()
  const older = page.match(/(?:atob\(|const encodedHost=)"([A-Za-z0-9+/=]+)"/)?.[1]
  if (!older) throw Error("This page has no Rend web player.")
  return inflateSync(Buffer.from(older, "base64")).toString()
}
