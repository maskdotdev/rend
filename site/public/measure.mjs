import { game } from "./common.mjs"
onmessage = async ({ data: name }) => {
  try {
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
