// Turns the original siege's version 1 cases into ordinary Emberfall recordings. The public game plays
// the orders again, and a tape is returned only if replaying it gives the recorded score and digest.
import { readProject } from "../export/project.mjs";
import { replay } from "../pixels/agent.mjs";
import { machine } from "../pixels/machine.mjs";
import { Refusal, load, verifyCase, verdicts } from "./search.mjs";

// Input bits of examples/emberfall. An order acts at the pointer before its input's tick passes.
const start = 8, pause = 32;
const orders = { rally: 2048, fire: 4096, frost: 8192 };
const hold = 16384; // no time passes
const originalRules = 1;

const open = () => machine(readProject("emberfall"));
const hex = (word) => word.toString(16).padStart(8, "0");

// One input for each tick, and one more for each order that shares a tick or comes at the very end.
function* inputs(ticks, casts) {
  let tick = 0, first = start;
  for (const [index, cast] of casts.entries()) {
    while (tick < cast.tick) {
      yield [first, 0, 0];
      first = 0;
      tick++;
    }
    const held = tick === ticks || casts[index + 1]?.tick === tick;
    yield [first | orders[cast.action] | (held ? hold : 0), cast.x, cast.y];
    first = 0;
    if (!held) tick++;
  }
  if (!ticks && first) yield [start | hold, 0, 0];
  while (tick++ < ticks) {
    yield [first, 0, 0];
    first = 0;
  }
}

/** Reads and checks a version 1 case before handing the recording to either player. */
export async function importCase(path, world) {
  const file = load(path, false);
  const { seed, ticks, casts } = file;
  world ??= await open();
  world.reset(seed, 0, originalRules);
  const tape = new world.codec.Tape(seed, 0, originalRules);
  let given = 0;
  for (const input of inputs(ticks, casts)) {
    world.tick(...input);
    if (!tape.append(...input)) throw new Refusal("The siege recording is full");
    if ((input[0] & (orders.rally | orders.fire | orders.frost)) && world.observe().casts !== ++given)
      throw new Refusal(`cast ${given} at tick ${casts[given - 1].tick} is not ready`);
    if (world.outcome() !== "running") break;
  }
  if (given < casts.length) throw new Refusal(`cast ${given + 1} comes after the siege ended`);
  // A partial case hands control back at its last tick. Leave the clock stopped until the player resumes.
  if (world.outcome() === "running") {
    world.tick(pause, 0, 0);
    if (!tape.append(pause, 0, 0)) throw new Refusal("The siege recording is full");
  }
  const bytes = Buffer.from(tape.encode(world.s));
  const { metrics } = replay(world, world.codec.openTape(bytes));
  const outcome = verifyCase(path, file, { ...metrics, verdict: verdicts[metrics.phase],
    digest: hex(metrics.digestHigh) + hex(metrics.digestLow) });
  return { bytes, outcome };
}
