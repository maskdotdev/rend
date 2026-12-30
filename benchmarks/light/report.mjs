// The stored result of tools/check-light: proof.json, beside the download it measured.
//
//   node benchmarks/light/report.mjs check DIR PIXELS HEADLESS.json
//   node benchmarks/light/report.mjs record DIR PIXELS HEADLESS.json [TRIAL.json...]
//   node benchmarks/light/report.mjs verify DIR [--live]
//
// check tests a headless run and writes nothing. verify rebuilds the whole proof from its raw measurements, the
// download and this project's budget. It needs only Node. Run ./rend export check on the same folder to replay the game.
import { readFileSync, realpathSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { verifyLightProof } from "../../tools/export/light-proof.mjs"
import { sha256 } from "../../tools/export/project.mjs"
import { projects } from "../../tools/export/resolver.mjs"

const LIVE_TRIALS = 3
const FRAMES = 303
/** The frames of tests/light-frames.c, 320 by 180 in BGRA. The same pixels were checked against OpenGL. */
export const PIXELS = "c7b4041b95e9ebf7fac80e2c0c976a0fa587af3ce131df492e6610f650aceaae"

const root = fileURLToPath(new URL("../../", import.meta.url))
const readJson = path => JSON.parse(readFileSync(path, "utf8"))
const plain = value => JSON.parse(JSON.stringify(value))

/** Finds the light download and ties it to its receipt and to the budget in this checkout. */
function readPackage(folder) {
  const release = join(folder, "sunskip/v1/macos-arm64-light")
  const receipt = readJson(join(release, "receipt.json"))
  const hash = sha256(readFileSync(join(release, "Sunskip.zip")))
  if (receipt.format !== "rend.export.1" || receipt.player !== "light" || receipt.file !== "Sunskip.zip") {
    throw Error("receipt.json does not describe the light player")
  }
  if (receipt.sha256 !== hash) throw Error("Sunskip.zip differs from its receipt")
  if (!isDeepStrictEqual(receipt.memory, projects("light-budget", ["tests/fixtures/sprites"], receipt.files))) {
    throw Error("The receipt's memory budget differs from this project")
  }
  return { sha256: hash, memory: receipt.memory }
}

/**
 * Builds the complete proof, or throws if a measurement is missing or over its limit.
 * `measure` checks the raw headless run and trials. This file only stores them.
 */
export function makeProof(folder, { pixels, headless, trials }, measure = verifyLightProof) {
  if (pixels !== PIXELS) throw Error(`The ${FRAMES} frames hash to ${pixels}, expected ${PIXELS}`)
  if (!Array.isArray(trials) || ![0, LIVE_TRIALS].includes(trials.length)) {
    throw Error(`Found ${trials?.length ?? "no list of"} live trials, expected ${LIVE_TRIALS}, or 0 for a headless proof`)
  }
  if (JSON.stringify([headless, trials]).includes("/")) throw Error("Raw measurements must not contain a path")
  const { sha256: archive, memory } = readPackage(folder)
  return plain({
    format: "rend.light.1",
    mode: trials.length ? "live" : "headless",
    archive,
    pixels: { frames: FRAMES, sha256: pixels },
    gates: { memory, trials: trials.length },
    headless,
    trials,
    summary: measure(memory, headless, trials),
  })
}

/** Recomputes a stored proof and returns it. Any difference throws, including an extra field. */
export function verifyProof(folder, { live = false } = {}, measure = verifyLightProof) {
  const stored = readJson(join(folder, "proof.json"))
  if (stored?.format !== "rend.light.1") throw Error("proof.json is not a rend.light.1 proof")
  if (live && stored.mode !== "live") throw Error(`This is a ${stored.mode} proof. --live needs ${LIVE_TRIALS} live trials.`)
  const { pixels, headless, trials } = stored
  const proof = makeProof(folder, { pixels: pixels?.sha256, headless, trials }, measure)
  for (const key of new Set([...Object.keys(proof), ...Object.keys(stored)])) {
    if (!isDeepStrictEqual(stored[key], proof[key])) throw Error(`proof.json has a different ${key} than its evidence gives`)
  }
  return proof
}

export function describe({ mode, archive, pixels, gates, summary }) {
  const count = n => n.toLocaleString("en-US")
  const size = bytes => `${(bytes / (1 << 20)).toFixed(2)} MiB (${count(bytes)} bytes)`
  const lines = [`Light player, ${mode} proof`]
  for (const [label, key, limit] of [
    ["Headless peak", "headlessBytes", "headlessLimitBytes"],
    ["Active in play", "activeBytes", "activeLimitBytes"],
    ["Live peak", "peakBytes", "peakLimitBytes"],
  ]) {
    if (summary[key] !== undefined) lines.push(`  ${label.padEnd(15)} ${size(summary[key])}, limit ${size(gates.memory[limit])}`)
  }
  const { rounds, ticks, elapsedNs } = summary
  lines.push(`  Headless play   ${count(Math.round(rounds * 1e9 / elapsedNs))} rounds/s (${rounds} rounds, ${count(ticks)} ticks)`)
  if (gates.trials) lines.push(`  Live trials     ${gates.trials} passed, highest figures shown`)
  lines.push(`  Exact pixels    ${pixels.frames} frames, SHA-256 ${pixels.sha256}`)
  lines.push(`  Download        SHA-256 ${archive}`)
  return lines.join("\n")
}

function main([command, folder, ...rest]) {
  const files = rest.slice(1).map(path => resolve(path))
  const valid = command === "verify" ? rest.length === 0 || (rest.length === 1 && rest[0] === "--live")
    : command === "check" ? rest.length === 2 : command === "record" && rest.length >= 2
  if (!folder || !valid) throw Error("usage: report.mjs check|record DIR PIXELS HEADLESS.json [TRIAL.json...], or verify DIR [--live]")
  folder = resolve(folder)
  process.chdir(root) // readProject uses paths from here.
  if (command === "verify") return console.log(describe(verifyProof(folder, { live: rest.length === 1 })))
  const [headless, ...trials] = files.map(readJson)
  const proof = makeProof(folder, { pixels: rest[0], headless, trials })
  if (command === "check") return
  writeFileSync(join(folder, "proof.json"), JSON.stringify(proof, null, 2) + "\n", { flag: "wx" })
  console.log(describe(proof))
}

// Resolve links such as /tmp, or the command would do nothing and appear to succeed.
if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`light report: ${error.message}`)
    process.exitCode = 1
  }
}
