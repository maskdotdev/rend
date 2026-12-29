// An agent loses a seed in Quiver, then a fork one tick before its first shot wins it. The public
// commands record all three runs. With --live, a signed Mac window and two browsers replay them and
// repeat the fork from real clicks and keys. Every client must write the same tape, byte for byte.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs, promisify } from "node:util"
import { readProject } from "../../tools/export/project.mjs"
import { headless as headlessModule, native, root, web } from "../../tools/pixels/build.mjs"
import { finalWorld, hooks, playMac, playWeb, together } from "../../tools/pixels/evidence.mjs"
import { tapeCodec } from "../../tools/pixels/tape.mjs"

const { live } = parseArgs({ options: { live: { type: "boolean" } } }).values
const SEED = 2 // the still first ring falls to either agent, the moving ones only to lead
const exec = promisify(execFile)
process.chdir(root)
const project = readProject("quiver"), codec = tapeCodec(project), space = project.bindings.Space
mkdirSync(".rend/qa/runs", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/runs/quiver-"))
const file = name => join(dir, name + ".qvr")
const rend = async (...args) => JSON.parse((await exec("./rend", args.map(String))).stdout)

async function headless() {
  await headlessModule(project) // once, before the commands share it
  const play = policy => () => rend("playtest", "quiver", "--policy", policy, "--seed", SEED, "--save", file(policy))
  const [snap, lead] = await together([play("snap"), play("lead")])
  assert.equal(snap.outcome, "loss")
  assert.ok(snap.metrics.hits < 3)
  assert.equal(lead.outcome, "win")
  assert.equal(lead.metrics.hits, 3)

  const original = readFileSync(file("snap")), tape = codec.openTape(original)
  let release = 1
  while (tape.at(release)[0] || !tape.at(release - 1)[0]) release++
  const at = release - 1
  const branch = await rend("fork", "quiver", file("snap"), "--at", at, "--keys", "none", "--policy", "lead",
    "--save", file("branch"))
  assert.equal(branch.outcome, "win")
  assert.equal(branch.parent, snap.hash)
  assert.deepEqual([branch.at.tick, branch.at.input, branch.at.replacement, branch.at.metrics.shots],
    [at, [space, 0, 0], [0, 0, 0], 0])
  assert.ok(original.equals(readFileSync(file("snap"))), "The fork changed its parent")
  const forked = codec.openTape(readFileSync(file("branch")))
  for (let i = 0; i < at; i++) assert.deepEqual(forked.at(i), tape.at(i))

  const damaged = Buffer.from(original)
  damaged[damaged.length - 1] ^= 1
  writeFileSync(file("damaged"), damaged)
  const runs = { snap, lead, branch }
  await together([
    ...Object.entries(runs).map(([name, run]) => async () => {
      const again = await rend("replay", "quiver", file(name))
      assert.deepEqual([again.verified, again.outcome, again.metrics, again.inputs, again.hash],
        [true, run.outcome, run.metrics, run.inputs, run.hash])
    }),
    () => assert.rejects(rend("replay", "quiver", file("damaged")), /checksum/),
    ...[[], ["--target", "headless"], ["--target=headless"]].map(target => () => assert.rejects(
      rend("replay", "quiver", file("snap"), ...target, "--evidence", join(dir, "refused")), /--evidence needs --target/)),
    () => assert.rejects(rend("replay", "quiver", file("damaged"), "--target", "web", "--evidence", join(dir, "refused")), /checksum/),
  ])
  assert.equal(existsSync(join(dir, "refused")), false)
  return { at, runs }
}

// The shared hooks and the takeover, in one header.
function takeoverHooks() {
  const header = ".rend/qa/quiver_qa.h", draft = join(dir, "quiver_qa.h")
  writeFileSync(draft, ["#define QA_EVENTS\n", readFileSync(hooks), readFileSync("tests/pixels/quiver_qa.h")].join(""))
  renameSync(draft, header)
  return header
}

// A replay of each agent, and the losing replay with the fork played into it.
const mac = (app, { at }) => [["snap", "snap"], ["lead", "lead"], ["fork", "snap", "branch"]]
  .map(([name, source, branch], slot) => async signal => {
    const result = await playMac(project, app, join(dir, "mac-" + name), {
      file: file(source), expected: readFileSync(file(branch ?? source)), signal,
      env: { QUIVER_SLOT: String(slot), QUIVER_BRANCH: branch && file(branch), QUIVER_AT: String(at) },
    })
    assert.equal(result.recording, "identical")
    return [name, result]
  })

const browser = (engine, pages, { at }) => signal => playWeb(project, engine, signal, async player => {
  const { page, advance, stats } = player, folder = name => join(dir, `${engine}-${name}`), results = {}
  for (const source of ["snap", "lead"]) {
    results[source] = await player.replay(pages[source], folder(source), readFileSync(file(source)))
    assert.equal(results[source].recording, "identical")
  }

  await player.open(pages.snap)
  await advance(at)
  assert.deepEqual([(await stats()).watching, (await stats()).played], [true, at])
  await page.mouse.click(0, 0) // the agent's pointer stays in this corner
  assert.equal((await stats()).watching, false)
  const bytes = readFileSync(file("branch")), branch = codec.openTape(bytes)
  for (let tick = at, held = false; tick < branch.length;) {
    const down = branch.at(tick)[0] === space
    if (down !== held) await page.keyboard[down ? "down" : "up"]("Space")
    held = down
    let end = tick + 1
    while (end < branch.length && (branch.at(end)[0] === space) === down) end++
    await advance(end - tick)
    tick = end
  }
  await player.check(await finalWorld(project, bytes), "the end of the fork")
  assert.equal(await player.save(folder("fork"), bytes), "identical")
  return results
})

// The same replay through the public command, whose window opens in the middle of the display.
async function command() {
  const { hash, evidence } = await rend("replay", "quiver", file("snap"), "--target", "both", "--evidence", join(dir, "public"))
  const { folder, macos, chromium, webkit } = evidence, original = readFileSync(file("snap"))
  assert.ok(original.equals(readFileSync(join(folder, "original.qvr"))))
  assert.deepEqual(JSON.parse(readFileSync(join(folder, "report.json"))).evidence, evidence)
  assert.deepEqual([hash, macos.clock, chromium.clock, webkit.clock],
    [codec.openTape(original).finalHash, "real time", "simulated 60 Hz", "simulated 60 Hz"])
  return evidence
}

const [report, app] = await together([headless,
  async () => live && native(project, { qa: true, qaHeader: takeoverHooks() })])
if (live) {
  const page = source => () => web(project, { tape: readFileSync(file(source)) })
  const [snap, lead] = await together([page("snap"), page("lead")])
  const [published, chromium, webkit, ...windows] = await together([command,
    ...["chromium", "webkit"].map(engine => browser(engine, { snap, lead }, report)), ...mac(app, report)], 120)
  Object.assign(report, { macos: Object.fromEntries(windows), chromium, webkit, command: published })
}
writeFileSync(join(dir, "evidence.json"), JSON.stringify(report, null, 2) + "\n")
console.log(JSON.stringify(report))
console.log(`Quiver ${live ? "matched on Mac, Chromium and WebKit" : "passed headlessly"}. Evidence is in ${dir}`)
