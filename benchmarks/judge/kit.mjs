#!/usr/bin/env node
// Builds the blind ranking kit in .rend/ranking: a page, one offline file per variant, and the key.
//   node benchmarks/judge/kit.mjs [--seed N]
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { basename, join } from "node:path"
import { inflateSync } from "node:zlib"
import { unpack } from "../../platform/web/unpack.mjs"
import { readProject } from "../../tools/export/project.mjs"
import { copy, pixelPage, pool, root, sha, stageModule, work } from "./build.mjs"
import { games, variants } from "./variants.mjs"

const out = join(root, ".rend/ranking"), KEY = "DO-NOT-OPEN-key.json"
const here = file => new URL(file, import.meta.url)
const text = file => readFileSync(join(root, file), "utf8"), base64 = file => readFileSync(join(root, file), "base64")

/** A shuffle that a seed repeats. */
function shuffler(seed) {
  let r = Math.imul(seed, 2654435761) >>> 0 || 1
  const below = n => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) % n }
  for (let i = 0; i < 16; i++) below(2)
  return list => {
    const copy = [...list]
    for (let i = copy.length - 1; i > 0; i--) { const j = below(i + 1); [copy[i], copy[j]] = [copy[j], copy[i]] }
    return copy
  }
}

/** Games in a shuffled order, and the variants of each in a shuffled order. Names only give that order. */
export function deal(seed) {
  const shuffle = shuffler(seed)
  return shuffle(Object.keys(games)).map((game, i) => ({ game, about: games[game].about,
    entries: shuffle(variants.filter(v => v.game === game)).map((variant, j) => ({ name: `${i + 1}${"ABCDEFGH"[j]}`, variant })) }))
}

let host
/** The stage player, bundled once. The site keeps its modules flat, so this does too. */
function stageHost() {
  if (host) return host
  mkdirSync(work, { recursive: true })
  const dir = mkdtempSync(join(work, "host-"))
  try {
    copyFileSync(join(root, "site/public/arcade.mjs"), join(dir, "arcade.mjs"))
    for (const name of ["foxfire", "driftline"]) copyFileSync(join(root, `examples/${name}/sound.mjs`), join(dir, name + "-sound.mjs"))
    for (const name of ["game", "renderer", "buttons", "sound"]) copyFileSync(join(root, `platform/web/${name}.mjs`), join(dir, name + ".mjs"))
    copyFileSync(here("stage.mjs"), join(dir, "stage.mjs"))
    execFileSync("bun", ["--no-env-file", "build", join(dir, "stage.mjs"), "--target=browser", "--minify", "--outfile", join(dir, "host.js")], { stdio: "ignore" })
    return host = readFileSync(join(dir, "host.js"), "utf8").replace(/<\/script/gi, "<\\/script")
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

async function stagePage(variant) {
  const { game } = variant, { art, sounds: { recordings } } = readProject(game)
  const sounds = Object.fromEntries(Object.entries(recordings).map(([name, file]) => [name, base64(file)]))
  const packed = { name: game, sounds, wasm: (await stageModule(variant)).toString("base64"),
    vert: base64("engine/shaders/stage.vert"), atlas: base64(art.atlas), sky: base64(art.backdrop),
    frag: Buffer.from(text("engine/shaders/draw.frag") + text(art.material)).toString("base64") }
  const values = { PACKED: JSON.stringify(packed), HOST: stageHost() }
  return readFileSync(here("stage.html"), "utf8").replace(/@(PACKED|HOST)@/g, (_, name) => values[name])
}

/** Everything a curious person could read in a finished file, with the packed parts unpacked. */
export function contents(page) {
  const parts = [page]
  const bundle = page.match(/id="bundle">([^<]*)</)?.[1]
  if (bundle !== undefined) {
    const bytes = Buffer.from(unpack(bundle, Math.floor(Buffer.byteLength(bundle) / 7) * 6))
    parts.push(inflateSync(bytes).toString("latin1")) // the game. Any art follows and is the same in every variant
  }
  for (const [, code] of page.matchAll(/atob\("([A-Za-z0-9+/=]+)"\)/g)) parts.push(inflateSync(Buffer.from(code, "base64")).toString())
  const packed = page.match(/id="packed">([^<]*)</)?.[1]
  if (packed) for (const value of [JSON.parse(packed).wasm, JSON.parse(packed).frag]) parts.push(Buffer.from(value, "base64").toString("latin1"))
  return parts.join("\n")
}

/** Words that would give a variant away: its id, its intent, its patch and the folders it was built in. */
export function leaks(files) {
  const found = []
  const secrets = variants.flatMap(({ id, intent, patch }) => [id, ...(patch.length ? [intent, ...intent.split(". ").slice(1)] : []),
    ...patch.flatMap(([, , to]) => to.trim().length > 14 ? [to.trim()] : [])])
  const always = [...secrets, "Perhaps better", "Worse.", ".rend/judge", "benchmarks/judge", "variants.mjs", "sourceMappingURL", root, KEY]
  for (const [name, page] of files) {
    const all = contents(page)
    // "Mind the thorns" is a line that the changed game shows, so whoever plays it sees it anyway.
    for (const word of always) if (all.includes(word) && word !== "MIND THE THORNS") found.push(`${name} contains "${word}"`)
  }
  return found
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const at = process.argv.indexOf("--seed"), seed = at < 0 ? 20261225 : Number(process.argv[at + 1])
  if (!Number.isInteger(seed) || seed < 0) throw Error("--seed needs a whole number")
  const sets = deal(seed), entries = sets.flatMap(s => s.entries)
  stageHost()
  // The first page of a game with art packs it for the others, so let one go ahead.
  const first = sets.flatMap(s => s.entries.slice(0, 1)), rest = entries.filter(e => !first.includes(e))
  const built = new Map()
  const make = async ({ name, variant }) => { built.set(name, games[variant.game].host === "stage" ? await stagePage(variant) : await pixelPage(variant)) }
  await pool(first, make)
  await pool(rest, make)

  const key = { warning: "DO NOT OPEN before every variant is rated. This names the change in each one.", seed,
    names: Object.fromEntries(entries.map(({ name, variant }) => [name, { id: variant.id, source: basename(copy(variant)), sha256: sha(built.get(name)), intent: variant.intent }])) }
  key.kit = sha(JSON.stringify(key)).slice(0, 12)
  const list = { kit: key.kit, sets: sets.map(({ about, entries }) => ({ about, names: entries.map(e => e.name) })) }
  const page = readFileSync(here("page.html"), "utf8").replace("@KIT@", () => JSON.stringify(list))
  const files = new Map([["index.html", page], ...entries.map(({ name }) => [`games/${name}.html`, built.get(name)])])
  const found = leaks(files)
  if (found.length) throw Error("The kit would give the answer away.\n" + found.join("\n"))

  mkdirSync(join(root, ".rend"), { recursive: true })
  const stage = mkdtempSync(join(root, ".rend/ranking-"))
  try {
    mkdirSync(join(stage, "games"))
    for (const [name, data] of files) writeFileSync(join(stage, name), data)
    writeFileSync(join(stage, KEY), JSON.stringify(key, null, 1) + "\n")
    rmSync(out, { recursive: true, force: true })
    renameSync(stage, out)
  } finally { rmSync(stage, { recursive: true, force: true }) }
  const size = [...files.values()].reduce((sum, data) => sum + Buffer.byteLength(data), 0)
  console.log(`${entries.length} variants, ${(size / 1e6).toFixed(1)} MB, kit ${key.kit}. No leaks found in ${files.size} files.\nOpen ${join(out, "index.html")}`)
}
