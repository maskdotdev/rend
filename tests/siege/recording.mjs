import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { readProject } from "../../tools/export/project.mjs";
import { machine } from "../../tools/pixels/machine.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
mkdirSync(join(root, ".rend/qa"), { recursive: true });
const dir = mkdtempSync(join(root, ".rend/qa/recording-"));
after(() => rmSync(dir, { recursive: true }));

const world = await machine(readProject("emberfall"));
const load = (file) => JSON.parse(readFileSync(file));
// The command turns a case into a recording. This machine plays it on its own, up to the last input.
let id = 0;
function converted(file) {
  const save = join(dir, ++id + ".emb");
  const { status, stdout } = spawnSync("./rend", ["siege", "convert", file, "--save", save], { cwd: root, encoding: "utf8" });
  const told = JSON.parse(stdout);
  if (status) return { status, message: told.message };
  const tape = world.codec.openTape(readFileSync(save));
  const inputs = Array.from({ length: tape.length }, (_, i) => tape.at(i));
  world.reset(tape.seed, tape.policy, tape.rules);
  for (const input of inputs) world.tick(...input);
  assert.equal(world.codec.worldHash(world.s), tape.finalHash);
  return { status, told, inputs };
}
const START = 8, RALLY = 2048, FIRE = 4096, FROST = 8192, HOLD = 16384;

// Create each short case with the native battle, then read the actual inputs of its public tape.
test("orders become inputs at their own tick", () => {
  const order = (tick, action, x, y) => ["--cast", [tick, action, x, y].join(":")];
  const plays = (ticks, casts = []) => {
    const file = join(dir, ++id + ".json");
    execFileSync("./rend", ["siege", "playtest", "--save", file, "--ticks", ticks, ...casts.flat()]);
    const { inputs } = converted(file);
    assert.deepEqual(inputs.pop(), [32, 0, 0], "hand back a paused battle");
    world.tick(0, 0, 0);
    assert.equal(world.observe().tick, ticks);
    world.tick(START, 0, 0);
    assert.equal(world.observe().tick, ticks + 1);
    return inputs;
  };
  assert.deepEqual(plays(0), [[START | HOLD, 0, 0]]);
  assert.deepEqual(plays(3), [[START, 0, 0], [0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(plays(0, [order(0, "frost", 1535, 863), order(0, "fire", 0, 0)]),
    [[START | FROST | HOLD, 1535, 863], [FIRE | HOLD, 0, 0]]);
  assert.deepEqual(plays(2, [order(0, "rally", 1, 2), order(0, "fire", 3, 4), order(0, "frost", 5, 6)]),
    [[START | RALLY | HOLD, 1, 2], [FIRE | HOLD, 3, 4], [FROST, 5, 6], [0, 0, 0]]);
  assert.deepEqual(plays(3, [order(1, "fire", 1, 2), order(2, "rally", 3, 4), order(3, "frost", 5, 6)]),
    [[START, 0, 0], [FIRE, 1, 2], [RALLY, 3, 4], [FROST | HOLD, 5, 6]]);
});

// The checksums these cases were published with.
const historical = {
  hold: "5229e9a38eef65d565d6d82e638ed28d6b1aea0e9579810d8abe9a357370b3ff",
  breach: "aefae23d09c1b23bb6d145b71e64bc4bec5e51f0ad1b6e2c7f25d7d16f602558",
  perfect: "1d74337a953eeddd99d5f9a4d3f27f22fe1b3846a81914eef2da650a9067c295",
};
const fixture = (name) => join(root, "examples/siege/cases", name + ".json");

test("the original cases are unchanged", () => {
  for (const [name, checksum] of Object.entries(historical)) assert.equal(load(fixture(name)).checksum, checksum, name);
});

test("the original cases play the same in Emberfall", () => {
  for (const name of Object.keys(historical)) {
    const file = fixture(name);
    const { told: { ok, mode, saved, ...outcome } } = converted(file);
    const { seed, ticks, casts, expect, digest } = load(file);
    assert.deepEqual(outcome, { file, seed, ticks, casts, ...expect, digest }, name);
    const { tick, gate, kills, losses, digestHigh, digestLow } = world.observe();
    assert.deepEqual({ tick, gate, kills, losses }, { tick: expect.tick, gate: expect.gate, kills: expect.kills, losses: expect.losses });
    assert.equal([digestHigh, digestLow].map((word) => word.toString(16).padStart(8, "0")).join(""), digest);
  }
});

test("reject a damaged case and a valid case with a different outcome", () => {
  const { checksum, ...body } = load(fixture("breach"));
  const path = join(dir, "changed.json");
  body.expect.gate++;
  writeFileSync(path, JSON.stringify({ ...body, checksum }));
  const refused = (status, message) => {
    const result = converted(path);
    assert.equal(result.status, status);
    assert.match(result.message, message);
  };
  refused(2, /checksum/);
  const updated = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  writeFileSync(path, JSON.stringify({ ...body, checksum: updated }));
  refused(1, /gate was 1, now 0/);
});
