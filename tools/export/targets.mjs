import { projects } from "./resolver.mjs"

// Argument parsing, including --help, must work before any build tool is available.
export const targets = {
  web: ["wasm32"], online: ["wasm32"], macos: ["arm64", "x64"], linux: ["arm64", "x64"], windows: ["x64", "arm64"],
  android: ["arm64"], "ios-simulator": ["arm64"], ios: ["arm64"],
}

// The resolver sends all decisions with the project. A standalone session or an
// in-memory project asks for the same decisions once for the entire export.
export const players = (project, choice) => projects("targets", [choice ?? ""], project)

export function playerFor(rows, { name, arch }) {
  const row = rows.find(item => item.target === name && item.arch === arch)
  if (!row) throw Error(`Unknown export target ${name} for ${arch}`)
  if (row.refused) throw Error(row.refused)
  return row.player
}
