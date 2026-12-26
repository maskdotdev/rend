// Runs a Blood game compiled to WebAssembly and checks every frame it returns.
// docs/preview-protocol.md describes both buffers.

export const INPUT_WORDS = 40;
export const OUTPUT_WORDS = 12328;
export const MAX_MODULE_BYTES = 8 * 1024 * 1024;

const STATE_WORDS = 32;
const STATE_IN_INPUT = 8;
const FIXED_STAGE = 1; // schema of games on the 960 x 540 stage
const DYNAMIC_STAGE = 3; // schema of games that report their own stage size
const EVENT_STAGE = 4; // the same with events in the last two header words
const [TICK, HELD, HELD_POINTER, HELP, SUSPENDED] = [1, 4, 5, 6, 10];
const [COUNT, ACTIVATED, COMMAND, PAUSE, STAGE, EVENTS, DRAWS] = [32, 33, 34, 35, 36, 38, 40];
const MAX_STAGE_SIDE = 4096;
const RESIZE = 9;
const DRAW_WORDS = 12;
const MAX_DRAWS = 1024;
const [SPRITE, BACKDROP, RING, LAST_KIND] = [1, 2, 4, 5];
const ATLAS = [1024, 512];
const LARGE_ATLAS = [2048, 2048];
const SPRITES_ATLAS = [512, 256];

const OK = 1;
const RESTART = 3;
const REFUSALS = [
  "game trapped",
  "",
  "bad buffer or ABI",
  "restart required: the game cannot continue from this state",
  "invalid checkpoint",
  "stale input: the game has moved past the expected tick",
  "invalid request",
];

/** Fetches and prepares a game. Rejects anything that is not a same-origin, import-free Blood game. */
export async function loadGame(url, signal) {
  const response = await fetch(url, { mode: "same-origin", redirect: "error", signal });
  if (!response.ok) throw new Error(`could not load game: HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_MODULE_BYTES) {
    await response.body?.cancel();
    checkSize(declared);
  }
  return createGame(await response.arrayBuffer());
}

/**
 * Prepares a game from module bytes. With `sprites`, its frames may hold only what the sprite-only
 * renderer draws: solids and plain sprites from a 512 x 256 atlas. With `largeAtlas`, sprites may
 * come from an atlas of up to 2048 x 2048, as in the renderer with the same option.
 */
export async function createGame(bytes, { sprites = false, largeAtlas = false } = {}) {
  checkSize(bytes.byteLength);
  const module = await WebAssembly.compile(bytes);
  checkInterface(module);
  return new Game(module, await WebAssembly.instantiate(module, {}), { sprites, largeAtlas });
}

/** For the local replay worker. Keep browser compilation asynchronous. */
export function createGameSync(bytes, { sprites = false, largeAtlas = false } = {}) {
  checkSize(bytes.byteLength);
  const module = new WebAssembly.Module(bytes);
  checkInterface(module);
  return new Game(module, new WebAssembly.Instance(module, {}), { sprites, largeAtlas });
}

/** FNV-1a over the words in use. Matches the desktop host. */
export function frameHash(output) {
  const end = DRAWS + output[COUNT] * DRAW_WORDS;
  if (!(end <= output.length)) throw new RangeError(`cannot hash ${end} words of ${output.length}`);
  let hash = 2166136261;
  for (let i = 0; i < end; i += 1) hash = Math.imul(hash ^ output[i], 16777619);
  return hash >>> 0;
}

/**
 * The events of a call in the order the game reported them, as `{ id, level }`. Only games with
 * checkpoint schema 4 have any. engine/src/events.blood packs them.
 */
export function readEvents(output) {
  const events = [];
  if (output[0] !== EVENT_STAGE) return events;
  for (let slot = 0; slot < 8; slot += 1) {
    const code = (output[EVENTS + (slot >> 2)] >>> ((slot & 3) * 8)) & 255;
    if (code === 0) break;
    events.push({ id: code >> 3, level: code & 7 });
  }
  return events;
}

class Game {
  #module;
  #profile;
  #memory;
  #frame = null; // null after a trap, until the next call starts a clean instance
  #step; // undefined when the game does not export rend_step
  #inputAt = 0;
  #outputAt = 0;
  #buffer;
  #input;
  #output;
  #header; // the output words before the draws

  constructor(module, instance, profile) {
    this.#module = module;
    this.#profile = profile;
    this.#open(instance);
  }

  /**
   * Runs one call. The result is a view of the game's memory, valid until the next call.
   * A rejected call also overwrites it, so keep a copy of the checkpoint.
   * Errors for a status the game returned carry it as `status`.
   */
  frame(input) {
    this.#call(input, false);
    checkOutput(this.#output, this.#profile);
    checkRender(input, this.#output);
    return this.#output;
  }

  /** Whether the game exports the optional rend_step. */
  get canStep() {
    return this.#module !== null && this.#step !== undefined;
  }

  /** Like `frame` without drawing. The view holds only the words before the draws, with a draw count of 0. */
  step(input) {
    // Checked first, so that an unsupported call leaves the last frame intact.
    if (this.#module !== null && !this.canStep) throw new Error("game does not export rend_step");
    this.#call(input, true);
    if (this.#output[DRAWS] !== 0xffffffff) throw new Error("step wrote past its 40-word output");
    checkHeader(this.#header);
    if (this.#header[COUNT] !== 0) throw new Error(`step has draw count ${this.#header[COUNT]}, expected 0`);
    checkRender(input, this.#header);
    return this.#header;
  }

  destroy() {
    this.#module = this.#memory = this.#frame = this.#step = null;
    this.#buffer = this.#input = this.#output = this.#header = null;
  }

  // Leaves an accepted but unchecked result in the output buffer.
  #call(input, stepping) {
    if (this.#module === null) throw new Error("game was destroyed");
    if (!(input instanceof Uint32Array) || input.length !== INPUT_WORDS) {
      throw new TypeError(`input must be a Uint32Array of ${INPUT_WORDS} words`);
    }
    if (this.#frame === null) this.#open(new WebAssembly.Instance(this.#module, {}));

    this.#input.set(input);
    // Both entries share one allocation. A step must never start a draw packet.
    if (stepping) this.#output[DRAWS] = 0xffffffff;
    // Otherwise a game that writes nothing would appear to repeat its last result.
    // The count starts out invalid for the kind of call.
    this.#output[0] = 0;
    this.#output[COUNT] = stepping ? 0xffffffff : 0;
    let status;
    try {
      status = stepping
        ? this.#step(this.#inputAt, INPUT_WORDS, this.#outputAt, DRAWS)
        : this.#frame(this.#inputAt, INPUT_WORDS, this.#outputAt, OUTPUT_WORDS);
    } catch (cause) {
      // A trap leaves the guest stack and allocator in an unknown state.
      this.#frame = null;
      throw refusal(0, `${REFUSALS[0]}: ${cause.message}`, cause);
    }
    if (this.#memory.buffer !== this.#buffer) this.#view();
    if (status !== OK) throw refusal(status, REFUSALS[status] || `game returned unknown status ${status}`);
  }

  #open({ exports }) {
    const { memory, rend_frame, rend_step, blood_alloc, __wasm_call_ctors } = exports;
    checkArity("rend_frame", rend_frame, 4);
    if (rend_step !== undefined) checkArity("rend_step", rend_step, 4);
    checkArity("blood_alloc", blood_alloc, 2);
    __wasm_call_ctors?.();
    this.#inputAt = blood_alloc(INPUT_WORDS * 4, 16) >>> 0;
    this.#outputAt = blood_alloc(OUTPUT_WORDS * 4, 16) >>> 0;
    checkSlots(memory.buffer, this.#inputAt, this.#outputAt);
    this.#memory = memory;
    this.#view();
    this.#step = rend_step;
    this.#frame = rend_frame;
  }

  // Growing memory detaches every earlier view.
  #view() {
    this.#buffer = this.#memory.buffer;
    this.#input = new Uint32Array(this.#buffer, this.#inputAt, INPUT_WORDS);
    this.#output = new Uint32Array(this.#buffer, this.#outputAt, OUTPUT_WORDS);
    this.#header = this.#output.subarray(0, DRAWS);
  }
}

function refusal(status, message, cause) {
  return Object.assign(new Error(message, { cause }), { status });
}

function checkSize(bytes) {
  if (bytes > MAX_MODULE_BYTES) throw new Error(`game module has ${bytes} bytes, the limit is ${MAX_MODULE_BYTES}`);
}

function checkInterface(module) {
  const imports = WebAssembly.Module.imports(module);
  if (imports.length > 0) {
    throw new Error(`game must import nothing, found ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}`);
  }
  const kinds = new Map(WebAssembly.Module.exports(module).map(({ name, kind }) => [name, kind]));
  for (const [name, kind] of [["memory", "memory"], ["rend_frame", "function"], ["blood_alloc", "function"]]) {
    if (kinds.get(name) !== kind) throw new Error(`game does not export ${kind} ${name}`);
  }
  if (kinds.has("rend_step") && kinds.get("rend_step") !== "function") {
    throw new Error("game exports rend_step, but not as a function");
  }
}

function checkArity(name, exported, expected) {
  if (exported.length !== expected) {
    throw new Error(`${name} takes ${exported.length} parameters, expected ${expected}`);
  }
}

function checkSlots(buffer, inputAt, outputAt) {
  if (!(buffer instanceof ArrayBuffer)) throw new Error("game memory must not be shared");
  for (const [name, at, words] of [["input", inputAt, INPUT_WORDS], ["output", outputAt, OUTPUT_WORDS]]) {
    if (at === 0) throw new Error(`game could not allocate its ${name} buffer`);
    if (at % 4 !== 0 || at + words * 4 > buffer.byteLength) {
      throw new Error(`game placed its ${name} buffer at ${at}, unaligned or outside memory`);
    }
  }
  if (inputAt < outputAt + OUTPUT_WORDS * 4 && outputAt < inputAt + INPUT_WORDS * 4) {
    throw new Error("game input and output buffers overlap");
  }
}

/** Throws unless the header and every draw packet follow the contract. Game-owned state is not judged. */
export function checkOutput(output, { sprites = false, largeAtlas = false } = {}) {
  if (output.length !== OUTPUT_WORDS) throw new Error(`frame has ${output.length} words, expected ${OUTPUT_WORDS}`);
  checkHeader(output);
  if (sprites && output[0] !== DYNAMIC_STAGE) throw new Error("a sprite-only game must report its stage");
  const count = output[COUNT];
  if (count < 1 || count > MAX_DRAWS) throw new Error(`draw count is ${count}, expected 1 to ${MAX_DRAWS}`);
  const atlas = sprites ? SPRITES_ATLAS : largeAtlas ? LARGE_ATLAS : ATLAS;
  for (let i = 0; i < count; i += 1) checkDraw(output, i, sprites, atlas, output[0] === EVENT_STAGE);
}

/** Checks the words before the draws, except the draw count. */
function checkHeader(output) {
  if (output[0] === 0) throw new Error("game reported success without a checkpoint");
  const dynamic = output[0] === DYNAMIC_STAGE || output[0] === EVENT_STAGE;
  if (!dynamic && output[0] !== FIXED_STAGE) {
    throw refusal(RESTART,
      `restart required: checkpoint schema is ${output[0]}, expected ${FIXED_STAGE}, ${DYNAMIC_STAGE} or ${EVENT_STAGE}`);
  }
  // With a dynamic stage, the help word belongs to the game.
  if (!dynamic && output[HELP] > 1) throw new Error(`help flag is ${output[HELP]}, expected 0 or 1`);
  if (output[SUSPENDED] > 1) throw new Error(`suspended flag is ${output[SUSPENDED]}, expected 0 or 1`);
  if (output[COMMAND] > (dynamic ? 0xffff : 2)) throw new Error(`unknown game command ${output[COMMAND]}`);
  if (output[PAUSE] > 1) throw new Error(`pause request is ${output[PAUSE]}, expected 0 or 1`);
  if (dynamic) {
    const width = output[STAGE];
    const height = output[STAGE + 1];
    if (width < 1 || width > MAX_STAGE_SIDE || height < 1 || height > MAX_STAGE_SIDE) {
      throw new Error(`stage ${width} x ${height} is outside 1 to ${MAX_STAGE_SIDE}`);
    }
  }
  if (output[0] === EVENT_STAGE) return checkEvents(output);
  for (let i = dynamic ? STAGE + 2 : STAGE; i < DRAWS; i += 1) {
    if (output[i] !== 0) throw new Error(`reserved word ${i} is ${output[i]}, expected 0`);
  }
}

/** Every used byte has an id, no id repeats and nothing follows the first empty byte. */
function checkEvents(output) {
  const events = readEvents(output);
  const ids = new Set(events.map((event) => event.id));
  const rest = events.length < 4
    ? (output[EVENTS] >>> (events.length * 8)) | output[EVENTS + 1]
    : events.length < 8 ? output[EVENTS + 1] >>> ((events.length - 4) * 8) : 0;
  if (rest !== 0 || ids.has(0) || ids.size !== events.length) {
    throw new Error(`malformed events ${output[EVENTS]}, ${output[EVENTS + 1]}`);
  }
}

function checkDraw(output, index, sprites, [atlasWidth, atlasHeight], backdrops) {
  const at = DRAWS + index * DRAW_WORDS;
  const kind = output[at];
  if (kind > LAST_KIND) throw new Error(`draw ${index}: unknown kind ${kind}`);
  if (sprites && kind > SPRITE) throw new Error(`draw ${index}: kind ${kind} is not available in a sprite-only game`);

  if (output[at + 1] > 8191 || output[at + 2] > 8191) {
    throw new Error(`draw ${index}: position ${output[at + 1]}, ${output[at + 2]} is over 8191`);
  }
  const width = output[at + 3];
  const height = output[at + 4];
  if (width < 1 || width > 4096 || height < 1 || height > 4096) {
    throw new Error(`draw ${index}: size ${width} x ${height} is outside 1 to 4096`);
  }

  const x = output[at + 5];
  const y = output[at + 6];
  const sourceWidth = output[at + 7];
  const sourceHeight = output[at + 8];
  if (kind === SPRITE) {
    if (sourceWidth < 1 || sourceHeight < 1 || x + sourceWidth > atlasWidth || y + sourceHeight > atlasHeight) {
      throw new Error(`draw ${index}: source ${x}, ${y}, ${sourceWidth} x ${sourceHeight} is outside the atlas`);
    }
  } else if ((x | y | sourceWidth | sourceHeight) !== 0) {
    throw new Error(`draw ${index}: kind ${kind} must not have a source`);
  }

  // A schema 4 game may also pass two values to its own backdrop material.
  const backdrop = backdrops && kind === BACKDROP;
  const maxEffect = !sprites && (kind === SPRITE || kind === RING || backdrop) ? 1000 : 0;
  const maxExtra = !sprites && (kind === SPRITE || backdrop) ? 1000 : 0;
  if (output[at + 10] > maxEffect || output[at + 11] > maxExtra) {
    throw new Error(`draw ${index}: effect ${output[at + 10]}, extra ${output[at + 11]} is over ${maxEffect}, ${maxExtra}`);
  }
}

/**
 * A render without ticks or an operation must return the supplied state. A resize may only change
 * game-owned words and cancel a press. A zero schema asks for a new game.
 */
export function checkRender(input, output) {
  const schema = input[STATE_IN_INPUT];
  if (schema === 0) return;
  if (output[0] !== schema) {
    throw refusal(RESTART, `restart required: checkpoint schema changed from ${schema} to ${output[0]}`);
  }
  if (input[1] !== 0) return;
  if (input[2] === RESIZE) checkResize(input, output);
  if (input[2] !== 0) return;
  if (schema === EVENT_STAGE && (output[EVENTS] | output[EVENTS + 1]) !== 0) throw new Error("render reported events");
  for (let i = 0; i < STATE_WORDS; i += 1) {
    const before = input[STATE_IN_INPUT + i];
    if (output[i] !== before) throw new Error(`render changed state word ${i} from ${before} to ${output[i]}`);
  }
}

function checkResize(input, output) {
  const kept = (word) => output[word] === input[STATE_IN_INPUT + word];
  for (const word of [TICK, SUSPENDED]) {
    if (!kept(word)) {
      throw new Error(`resize changed state word ${word} from ${input[STATE_IN_INPUT + word]} to ${output[word]}`);
    }
  }
  const cancelled = output[HELD] === 0 && output[HELD_POINTER] === 0;
  if (!cancelled && !(kept(HELD) && kept(HELD_POINTER))) {
    throw new Error("resize changed the held press without cancelling it");
  }
  if (output[ACTIVATED] !== 0 || output[COMMAND] !== 0 || output[PAUSE] !== 0) {
    throw new Error("resize activated a control, issued a command or requested a pause");
  }
}
