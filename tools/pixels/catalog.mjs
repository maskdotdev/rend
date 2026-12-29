import { projects } from "../export/resolver.mjs"

// Resolve the whole catalog in one process, including checks on unlisted libraries.
export const catalog = () => projects("catalog")
export const resolved = game => projects("games", [game, "--json"])

export function describe(game) {
  const { name, display, renderer, policies, tape, save, demo, server, recordedReplies } = game
  return { name, display, renderer, policies, recording: tape.extension, demo, saves: !!save,
    recordedReplies, seats: server?.seats ?? [] }
}
