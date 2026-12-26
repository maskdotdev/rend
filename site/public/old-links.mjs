// Replay links that start with 2 come from the first days of the site, when a run was 32 numbered words and not a World.
// Their moves mean almost the same. The checksum covers those words, so this writes them down once more to compare.
// A link stops working anyway once the rules of its game change.
const pair = (low, high) => (low | (high << 16)) >>> 0

const words = {
  foxfire: (fox, { s }, { chain }, notes) => [
    fox.height, fox.velocity + 512, fox.jumps, fox.rising, fox.air, fox.glide, fox.early, fox.dash,
    fox.tails, fox.sparks, fox.chain, s[chain[0] + 1], s[chain[0] + 2], fox.gain,
    pair(fox.launch | (fox.fizzle << 8), fox.pinned), pair(notes[0] | (notes[1] << 8), notes[2]),
  ],
  driftline: (car) => [
    pair(car.x + 8192, car.vx + 8192), pair(car.speed, car.carry), pair(car.slide + 1024, car.skid | (car.left << 8)),
    pair(car.next, car.draft), car.pot, pair(car.chain | (car.fuse << 8), car.held), pair(car.boost, car.burning),
    car.clock, car.label | (car.age << 8), car.amount, pair(car.close, car.slings), pair(car.drifted, car.best),
    car.rank, 0, 0, 0,
  ],
}
const lengths = { foxfire: 39168, driftline: 60000 }

export function secondFormat({ name, fields }) {
  return {
    /** Whoever took over started with empty hands, within the same tick. Only Foxfire's rules remember held buttons. */
    letGo({ machine }) {
      if (name === "foxfire") machine.s[fields.held[0]] = 0
    },
    digest({ world, machine, bot, keys }, player) {
      const state = [
        4, world.tick, world.points, world.outcome, world.hearts, world.distance, lengths[name], world.setting,
        bot ? 1 : 0, world.hurt, 0, world.flash, ...words[name](world, machine, fields, machine.notes),
        world.seed, bot ? keys : player, 0, 0,
      ]
      let hash = 2166136261
      for (const word of state) hash = Math.imul(hash ^ word, 16777619)
      return (hash >>> 0).toString(36)
    },
  }
}
