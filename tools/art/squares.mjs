// The native command streams complete lossless pages, then the Blood table.
import { pathToFileURL } from "node:url"
import { command, font } from "./fonts.mjs"

export function squareLetters(options) {
  return new Map(font("list", options).toString().trimEnd().split("\n").map(line => {
    const at = line.indexOf(" ")
    return [Number(line.slice(0, at)), line.slice(at + 1)]
  }))
}

export async function squares(options) {
  const output = font("squares", options), pictures = []
  for (let at = 0; ; ) {
    const n = output.readUInt32LE(at)
    at += 4
    if (!n) return { pictures, source: output.toString("utf8", at) }
    if (at + n > output.length) throw Error("Incomplete font page")
    pictures.push(output.subarray(at, at + n))
    at += n
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) command("squares")
