// Runs a Blood game compiled to WebAssembly and checks every frame it returns.
// docs/preview-protocol.md describes both buffers.

export const INPUT_WORDS = 40;
export const OUTPUT_WORDS = 12328;
export const MAX_MODULE_BYTES = 8 * 1024 * 1024;

const STATE_WORDS = 32;
const STATE_IN_INPUT = 8;
const SCHEMA = 1;
const [HELP, SUSPENDED] = [6, 10];
const [COUNT, COMMAND, PAUSE, RESERVED, DRAWS] = [32, 34, 35, 36, 40];
const DRAW_WORDS = 12;
const MAX_DRAWS = 1024;
const [SPRITE, RING, LAST_KIND] = [1, 4, 5];
const [ATLAS_WIDTH, ATLAS_HEIGHT] = [1024, 512];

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

/** Prepares a game from module bytes. */
export async function createGame(bytes) {
  checkSize(bytes.byteLength);
  const module = await WebAssembly.compile(bytes);
  checkInterface(module);
  return new Game(module, await WebAssembly.instantiate(module, {}));
}

/** For the local replay worker. Keep browser compilation asynchronous. */
export function createGameSync(bytes) {
  checkSize(bytes.byteLength);
  const module = new WebAssembly.Module(bytes);
  checkInterface(module);
  return new Game(module, new WebAssembly.Instance(module, {}));
}

/** FNV-1a over the words in use. Matches the desktop host. */
export function frameHash(output) {
  const end = DRAWS + output[COUNT] * DRAW_WORDS;
  if (!(end <= output.length)) throw new RangeError(`cannot hash ${end} words of ${output.length}`);
  let hash = 2166136261;
  for (let i = 0; i < end; i += 1) hash = Math.imul(hash ^ output[i], 16777619);
  return hash >>> 0;
}

class Game {
  #module;
  #memory;
  #run = null; // null after a trap, until the next frame starts a clean instance
  #inputAt = 0;
  #outputAt = 0;
  #buffer;
  #input;
  #output;

  constructor(module, instance) {
    this.#module = module;
    this.#open(instance);
  }

  /**
   * Runs one call. The result is a view of the game's memory, valid until the next call.
   * A rejected call also overwrites it, so keep a copy of the checkpoint.
   * Errors for a status the game returned carry it as `status`.
   */
  frame(input) {
    if (this.#module === null) throw new Error("game was destroyed");
    if (!(input instanceof Uint32Array) || input.length !== INPUT_WORDS) {
      throw new TypeError(`input must be a Uint32Array of ${INPUT_WORDS} words`);
    }
    if (this.#run === null) this.#open(new WebAssembly.Instance(this.#module, {}));

    this.#input.set(input);
    // Otherwise a game that writes nothing would appear to repeat its last frame.
    this.#output[0] = 0;
    this.#output[COUNT] = 0;
    let status;
    try {
      status = this.#run(this.#inputAt, INPUT_WORDS, this.#outputAt, OUTPUT_WORDS);
    } catch (cause) {
      // A trap leaves the guest stack and allocator in an unknown state.
      this.#run = null;
      throw refusal(0, `${REFUSALS[0]}: ${cause.message}`, cause);
    }
    if (this.#memory.buffer !== this.#buffer) this.#view();
    if (status !== OK) throw refusal(status, REFUSALS[status] || `game returned unknown status ${status}`);
    checkOutput(this.#output);
    checkRender(input, this.#output);
    return this.#output;
  }

  destroy() {
    this.#module = this.#memory = this.#run = this.#buffer = this.#input = this.#output = null;
  }

  #open({ exports }) {
    const { memory, rend_frame, blood_alloc, __wasm_call_ctors } = exports;
    checkArity("rend_frame", rend_frame, 4);
    checkArity("blood_alloc", blood_alloc, 2);
    __wasm_call_ctors?.();
    this.#inputAt = blood_alloc(INPUT_WORDS * 4, 16) >>> 0;
    this.#outputAt = blood_alloc(OUTPUT_WORDS * 4, 16) >>> 0;
    checkSlots(memory.buffer, this.#inputAt, this.#outputAt);
    this.#memory = memory;
    this.#view();
    this.#run = rend_frame;
  }

  // Growing memory detaches every earlier view.
  #view() {
    this.#buffer = this.#memory.buffer;
    this.#input = new Uint32Array(this.#buffer, this.#inputAt, INPUT_WORDS);
    this.#output = new Uint32Array(this.#buffer, this.#outputAt, OUTPUT_WORDS);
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
export function checkOutput(output) {
  if (output.length !== OUTPUT_WORDS) throw new Error(`frame has ${output.length} words, expected ${OUTPUT_WORDS}`);
  if (output[0] === 0) throw new Error("game reported success without a checkpoint");
  if (output[0] !== SCHEMA) {
    throw refusal(RESTART, `restart required: checkpoint schema is ${output[0]}, expected ${SCHEMA}`);
  }
  if (output[HELP] > 1) throw new Error(`help flag is ${output[HELP]}, expected 0 or 1`);
  if (output[SUSPENDED] > 1) throw new Error(`suspended flag is ${output[SUSPENDED]}, expected 0 or 1`);
  if (output[COMMAND] > 2) throw new Error(`unknown game command ${output[COMMAND]}`);
  if (output[PAUSE] > 1) throw new Error(`pause request is ${output[PAUSE]}, expected 0 or 1`);
  for (let i = RESERVED; i < DRAWS; i += 1) {
    if (output[i] !== 0) throw new Error(`reserved word ${i} is ${output[i]}, expected 0`);
  }
  const count = output[COUNT];
  if (count < 1 || count > MAX_DRAWS) throw new Error(`draw count is ${count}, expected 1 to ${MAX_DRAWS}`);
  for (let i = 0; i < count; i += 1) checkDraw(output, i);
}

function checkDraw(output, index) {
  const at = DRAWS + index * DRAW_WORDS;
  const kind = output[at];
  if (kind > LAST_KIND) throw new Error(`draw ${index}: unknown kind ${kind}`);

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
    if (sourceWidth < 1 || sourceHeight < 1 || x + sourceWidth > ATLAS_WIDTH || y + sourceHeight > ATLAS_HEIGHT) {
      throw new Error(`draw ${index}: source ${x}, ${y}, ${sourceWidth} x ${sourceHeight} is outside the atlas`);
    }
  } else if ((x | y | sourceWidth | sourceHeight) !== 0) {
    throw new Error(`draw ${index}: kind ${kind} must not have a source`);
  }

  const maxEffect = kind === SPRITE || kind === RING ? 1000 : 0;
  const maxExtra = kind === SPRITE ? 1000 : 0;
  if (output[at + 10] > maxEffect || output[at + 11] > maxExtra) {
    throw new Error(`draw ${index}: effect ${output[at + 10]}, extra ${output[at + 11]} is over ${maxEffect}, ${maxExtra}`);
  }
}

/** A render without ticks or an operation must return the supplied state. A zero schema asks for a new game. */
export function checkRender(input, output) {
  if (input[1] !== 0 || input[2] !== 0 || input[STATE_IN_INPUT] === 0) return;
  for (let i = 0; i < STATE_WORDS; i += 1) {
    const before = input[STATE_IN_INPUT + i];
    if (output[i] !== before) throw new Error(`render changed state word ${i} from ${before} to ${output[i]}`);
  }
}
