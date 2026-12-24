// The caller selects the rules before loading state. The original public
// build helpers accept false (siege) and true (Legions), including in tests.
const siege = { version: 1, count: 1000, guards: 400, words: 16384, folder: "", title: "Fractara Siege", flags: [] }
const legions = { version: 2, count: 10000, guards: 4000, words: 32768, folder: "legion", title: "Emberfall Legions", flags: ["-DSIEGE_LEGION"] }
const grand = { version: 3, count: 100000, guards: 40000, words: 301056, folder: "grand", title: "Emberfall Grand Siege", flags: ["-DSIEGE_LEGION", "-DSIEGE_GRAND"] }

export function roster(mode = false) {
  if (mode === "grand") return grand
  if (mode === true) return legions
  if (mode === false) return siege
  throw new Error("Unknown siege roster")
}
