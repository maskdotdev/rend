import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { readProject } from "../../tools/export/project.mjs";
import { machine } from "../../tools/pixels/machine.mjs";
import { importCase } from "../../tools/siege/recording.mjs";
import { load } from "../../tools/siege/search.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
mkdirSync(join(root, ".rend/qa"), { recursive: true });
const dir = mkdtempSync(join(root, ".rend/qa/recording-"));
after(() => rmSync(dir, { recursive: true }));

const world = await machine(readProject("emberfall"));
const START = 8, RALLY = 2048, FIRE = 4096, FROST = 8192, HOLD = 16384;

// Create each short case with the native battle, then read the actual inputs of its public tape.
test("orders become inputs at their own tick", async () => {
  let id = 0;
  const order = (tick, action, x, y) => ["--cast", [tick, action, x, y].join(":")];
  const plays = async (ticks, casts = []) => {
    const file = join(dir, ++id + ".json");
    execFileSync("./rend", ["siege", "playtest", "--save", file, "--ticks", ticks, ...casts.flat()]);
    const { bytes } = await importCase(file, world);
    const tape = world.codec.openTape(bytes);
    const inputs = Array.from({ length: tape.length }, (_, i) => tape.at(i));
    assert.deepEqual(inputs.pop(), [32, 0, 0], "hand back a paused battle");
    world.tick(0, 0, 0);
    assert.equal(world.observe().tick, ticks);
    world.tick(START, 0, 0);
    assert.equal(world.observe().tick, ticks + 1);
    return inputs;
  };
  assert.deepEqual(await plays(0), [[START | HOLD, 0, 0]]);
  assert.deepEqual(await plays(3), [[START, 0, 0], [0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(await plays(0, [order(0, "frost", 1535, 863), order(0, "fire", 0, 0)]),
    [[START | FROST | HOLD, 1535, 863], [FIRE | HOLD, 0, 0]]);
  assert.deepEqual(await plays(2, [order(0, "rally", 1, 2), order(0, "fire", 3, 4), order(0, "frost", 5, 6)]),
    [[START | RALLY | HOLD, 1, 2], [FIRE | HOLD, 3, 4], [FROST, 5, 6], [0, 0, 0]]);
  assert.deepEqual(await plays(3, [order(1, "fire", 1, 2), order(2, "rally", 3, 4), order(3, "frost", 5, 6)]),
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
  for (const [name, checksum] of Object.entries(historical)) assert.equal(load(fixture(name), false).checksum, checksum, name);
});

test("the original cases play the same in Emberfall", async () => {
  for (const name of Object.keys(historical)) {
    const file = fixture(name);
    const { outcome } = await importCase(file, world);
    const { seed, ticks, casts, expect, digest } = load(file, false);
    assert.deepEqual(outcome, { file, seed, ticks, casts, ...expect, digest }, name);
  }
});

test("reject a damaged case and a valid case with a different outcome", async () => {
  const { checksum, ...body } = load(fixture("breach"), false);
  const path = join(dir, "changed.json");
  body.expect.gate++;
  writeFileSync(path, JSON.stringify({ ...body, checksum }));
  await assert.rejects(importCase(path, world), { status: 2, message: /checksum/ });
  const updated = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  writeFileSync(path, JSON.stringify({ ...body, checksum: updated }));
  await assert.rejects(importCase(path, world), { status: 1, message: /gate was 1, now 0/ });
});
