import { pathToFileURL } from "node:url"
import { command, stamp } from "./fonts.mjs"

export const stampLetters = (surface, options) => stamp("letters", surface, options).source

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) command("letters")
