import { game } from "./common.mjs"
import { load, session } from "./arcade.mjs"
import { frameHash } from "./game.mjs"

// The two stage games emit draw commands for WebGL. Time the CPU work
// alone and label it separately from the pixel games' rasterization.
async function measurePackets(name) {
  const art = async (suffix) => {
    const r = await fetch("/art/" + name + suffix)
    if (!r.ok) throw Error("Missing " + name + suffix)
    return r.arrayBuffer()
  }
  const [{ wasm, info }, atlas, sky] = await Promise.all([load(name), art(".png"), art(".webp")])
  const run = await session(wasm, info, true)
  function reset() {
    run.reset()
    run.bot = true
  }
  function advance() {
    if (run.over) reset()
    run.tick()
  }
  reset()
  for (let i = 0; i < 500; i++) advance()
  for (let i = 0; i < 12; i++) run.draw()
  reset()
  let ticks = 0
  const start = performance.now()
  do {
    for (let i = 0; i < 256; i++) advance()
    ticks += 256
  } while (performance.now() - start < 750)
  const elapsedMs = performance.now() - start
  const timesMs = [],
    packetCounts = [],
    hashes = [],
    drawsPerSample = 24
  reset()
  for (let i = 0; i < 120; i++) {
    advance()
    const t = performance.now()
    let frame
    for (let repeat = 0; repeat < drawsPerSample; repeat++) frame = run.draw()
    timesMs.push((performance.now() - t) / drawsPerSample)
    packetCounts.push(frame[32])
    hashes.push(frameHash(frame).toString(16).padStart(8, "0"))
  }
  postMessage({
    name,
    agent: "pilot",
    phase: "CPU draw packet generation",
    resolution: [960, 540],
    ticks,
    drawsPerSample,
    elapsedMs,
    timesMs,
    hashes,
    packetCounts,
    finalHash: hashes.at(-1),
    moduleBytes: wasm.byteLength,
    packedArtBytes: atlas.byteLength + sky.byteLength,
    browser: navigator.userAgent,
    threads: navigator.hardwareConcurrency,
    timestamp: new Date().toISOString(),
  })
}
onmessage = async ({ data: name }) => {
  try {
    if (name === "foxfire" || name === "driftline") return await measurePackets(name)
    const world = await game(name),
      policy = name === "quiver" ? 1 : world.project.policies.indexOf("duelist")
    const profile = world.startProfile(policy)
    let seed = 1
    function advance() {
      if (world.outcome() !== "running") world.reset(++seed, profile)
      const input = world.agent(policy)
      world.tick(input)
      return input
    }
    world.reset(seed, profile)
    for (let i = 0; i < 500; i++) advance()
    for (let i = 0; i < 12; i++) world.draw()
    world.reset((seed = 1), profile)
    let ticks = 0
    const start = performance.now()
    do {
      for (let i = 0; i < 256; i++) advance()
      ticks += 256
    } while (performance.now() - start < 750)
    const elapsed = performance.now() - start
    world.reset((seed = 1), profile)
    // Coarse clocks can round a single fast Quiver draw to zero.
    const drawsPerSample = name === "quiver" ? 32 : 6
    const times = [],
      inputs = []
    for (let i = 0; i < 120; i++) {
      inputs.push(advance())
      const begin = performance.now()
      for (let repeat = 0; repeat < drawsPerSample; repeat++) world.draw()
      times.push((performance.now() - begin) / drawsPerSample)
    }
    postMessage({
      name,
      agent: world.project.policies[policy],
      resolution: [world.project.width, world.project.height],
      ticks,
      drawsPerSample,
      elapsedMs: elapsed,
      timesMs: times,
      inputs,
      finalHash: world.codec.worldHash(world.s),
      moduleBytes: world.moduleBytes,
      packedArtBytes: world.artBytes,
      memoryBytes: world.bytes,
      browser: navigator.userAgent,
      threads: navigator.hardwareConcurrency,
      timestamp: new Date().toISOString(),
    })
  } catch (e) {
    postMessage({ error: e.message })
  }
}
