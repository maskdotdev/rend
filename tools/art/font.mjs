import { pathToFileURL } from "node:url"
import { command, stamp } from "./fonts.mjs"

export const stampFont = (surface, options) => stamp("latin", surface, options)

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) command("latin")
