// Pages of artwork as each player reads them. html_pages.blood converts them and keeps the results in .rend/pages.
// The original PNG stays in the native package.
import { convertPage } from "../export/resolver.mjs"

/** A page for a player with machine code. It travels independently of the artwork that always stays in memory. */
export const nativeEncoder = mask => bytes => convertPage(bytes, mask ? "native-mask" : "native")
/** A page in blocks for the graphics card. See bake.blood for the formats and layouts. */
export const gpuEncoder = (format, layout) => bytes => convertPage(bytes, "gpu", String(format), String(layout & 7), ...(layout & 8 ? ["early"] : []))
