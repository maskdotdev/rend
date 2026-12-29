// Developer preview only. Moves a running session into a newly built game without a page load.
// tools/export/projects/src/dev.blood serves this file and every revision from the page's own origin.
const POLL = 250; // ms
const TRIAL = 60; // ticks a revision must survive on a copy of the session
const OUTPUT = 16, SHARED = 8; // output words, of which the first are public
const RESTART = 128;
const SCRIPT = 3; // an input source that a typed world never waits for

// Settings a player is built with. Changing one needs a new page or app.
const BUILT = ["renderer", "frameWords", "id", "title", "display", "width", "height", "words", "history", "keys", "bindings", "controls",
  "typed", "messages", "screen", "pictures", "audio", "save", "art", "sounds", "music", "vibration", "settings", "buttons", "reader", "typing", "demo", "pad", "touch", "backdrop", "tape"];

export function changed(before, after) {
  const fields = BUILT.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  if (before.presentation?.largeAtlas !== after.presentation?.largeAtlas) fields.push("largeAtlas");
  // The panel of a page has the choice, and a game without detail refuses it.
  if (before.presentation?.detail !== after.presentation?.detail) fields.push("detail");
  return fields;
}

// Says why a running session cannot become this revision, or nothing. The compiler wrote `layout`, which
// changes with every name, type and place in a typed world.
export function refusal(before, after) {
  if (before.layout !== after.layout) {
    return "the fields of World changed, and an old world would be read wrongly. Refresh the page for a new run";
  }
  const fields = changed(before, after);
  if (fields.length) return `export.json changed ${fields.join(", ")}. Refresh the page to use it`;
}

// Instantiates a revision in its own memory. Nothing here touches the running game.
export async function load(project, code, art) {
  const { width, height, words, history = 0, backdrop, typed } = project;
  const game = (await WebAssembly.instantiate(code, {})).instance.exports;
  game.__wasm_call_ctors();
  const size = { run: words, history, previous: words, output: OUTPUT,
    wall: backdrop ? width * height : 0, pixels: project.frameWords ?? width * height, art: art.length };
  const at = {};
  for (const [name, count] of Object.entries(size)) {
    at[name] = game.blood_alloc(Math.max(count, 1) * 4, 16) >>> 0;
    if (!at[name]) throw Error(`could not allocate ${count} words for ${name}`);
    new Uint32Array(game.memory.buffer, at[name], count).fill(0);
  }
  const next = { game, at, size, typed, span: project.frameSpan ?? size.pixels };
  view(next, "art").set(art);
  return next;
}

// Memory may grow during any call, so views are never kept.
function view({ game, at, size }, name) {
  return new Uint32Array(game.memory.buffer, at[name], size[name]);
}

// Copies the live session into the revision and proves that it runs there. Throws without
// changing the live session. Must stay synchronous, so no tick falls between the copy and the swap.
export function adopt(next, live) {
  const { game, at, size, typed, span } = next;
  const { seed, profile, version, access } = live;
  if (access === 1) throw Error("a preview must not use the player's save");
  // A typed session counts worlds where others count words.
  const pass = (...names) => names.flatMap((name) => [at[name], typed && (name === "run" || name === "previous") ? 1 : size[name]]);
  const world = ["run", "history", "previous"];
  const call = (name, ...values) => {
    if (game["rend_" + name](...values) >>> 0 !== 1) throw Error(`rend_${name} refused the session`);
  };
  const draw = () => call("draw", ...pass(...world, "art", "wall"), 256, at.pixels, span, ...pass("output"));

  for (const name of world) {
    if (live[name].length !== size[name]) throw Error(`the session has a different ${name} size`);
  }
  call("prepare", ...pass("art", "wall"));
  call("open", seed, profile, version, access, ...pass(...world, "output"));
  // A world of words has a private wall. A typed session can keep its stage and safe area.
  const output = view(next, "output").slice(), wall = view(next, "wall").slice();
  output.set(live.output.subarray(0, typed ? OUTPUT : SHARED));
  const restore = () => {
    for (const name of world) view(next, name).set(live[name]);
    view(next, "output").set(output);
    view(next, "wall").set(wall);
  };

  restore();
  // The same state must hold the same save, or its layout has moved.
  const saved = live.game.rend_profile(live.run.byteOffset, typed ? 1 : live.run.length) >>> 0;
  if (game.rend_profile(...pass("run")) >>> 0 !== saved) throw Error("the state layout or the save format changed");
  draw();
  for (let i = 0; i < TRIAL && !(view(next, "output")[0] & RESTART); i++) {
    call("advance", 0, 0, 0, typed ? SCRIPT : Math.max(access - 1, 0), ...pass(...world, "output"));
  }
  draw();
  restore();
  return next;
}

async function get(path) {
  const response = await fetch(path, { cache: "no-store" });
  if (!response.ok) throw Error(`${path} returned ${response.status}`);
  return response;
}

function base64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(text);
}

async function answer(tab, command, control, installed) {
  let response;
  try {
    if (command.op !== "status" && command.revision !== installed) {
      throw Error("The latest revision has not loaded. Wait for a reload or undo the edit.");
    }
    response = { ...await control(command), revision: installed };
    for (const key of ["tape", "image"]) if (response[key]) response[key] = base64(response[key]);
  } catch (error) {
    response = { error: String(error?.message ?? error) };
  }
  await fetch("/answer?tab=" + tab, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...response, id: command.id }) });
}

// read() returns { game, run, history, previous, output, seed, profile, version, access }.
// install({ game, at, size }) points the player at the new module and redraws. A page that draws packets also gives
// its presenter, whose prepare(bytes) compiles the new shaders and pictures and returns { commit, abort }.
export async function connect({ read, install, presenter, control }) {
  const tab = crypto.randomUUID();
  const { project, ...page } = JSON.parse(document.getElementById("preview").textContent);
  let seen = page.revision, installed = seen;
  for (;;) {
    await new Promise((done) => setTimeout(done, POLL));
    let next, code, art, error = null;
    try {
      next = await (await get("/preview?tab=" + tab)).json();
      if (next.command) {
        await answer(tab, next.command, control, installed);
      }
      if (next.revision === seen) continue;
      const files = [".wasm", ".art"].map((kind) => get("/" + next.revision + kind));
      [code, art] = await Promise.all(files.map(async (file) => (await file).arrayBuffer()));
    } catch { continue; } // the server is busy, gone, or already has a newer revision
    seen = next.revision;
    try {
      const reason = refusal(project, next.project);
      if (reason) throw Error(reason);
      const ready = await load(project, code, new Uint32Array(art));
      // Stage new textures and shaders before copying live state. A failed CPU or
      // GPU trial must leave both halves of the previous revision intact.
      const staged = await presenter?.prepare(new Uint8Array(art));
      try {
        install(adopt(ready, read()), next.project.picturePaths);
        staged?.commit();
        installed = seen;
      } catch (error) {
        staged?.abort();
        throw error;
      }
    } catch (cause) {
      error = String(cause?.message ?? cause);
      console.warn(`Kept the running game: ${error}`);
    }
    await fetch("/receipt", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: seen, error }) }).catch(() => {});
  }
}
