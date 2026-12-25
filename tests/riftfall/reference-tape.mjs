// The original RFR1 and RFR2 codec, frozen as an independent check on the shared players.
// Do not import it outside tests or update it along with platform/web/pixel-tape.mjs.
//
// Replay tapes: run-length encoded gameplay input with regression hashes.
// The FNV-1a hashes catch corruption and simulation drift. They are not
// cryptographic and give no protection against deliberate tampering.

// The rule version is part of the checksummed magic. All forks keep it.
const tapeV1 = 0x31524652, tapeV2 = 0x32524652;
const tapeHeaderWords = 6; // magic, seed, profile, ticks, final hash, checksum
const tapeChecksumWord = 5;
const tapeWorldWords = 16384;
const tapeMaxTicks = 216000; // One hour at 60 ticks per second.
const tapeMaxBytes = (tapeHeaderWords + tapeMaxTicks * 2) * 4;
const tapeMaxKeys = 0x3ffff;
const tapeMaxProfile = 0xffffff;
const tapeMaxX = 959;
const tapeMaxY = 539;

// Second word of a run: x in bits 0-9, y in bits 10-19, run length - 1 in bits 20-31.
const tapeEventMask = 0xfffff;
const tapeRunUnit = 0x100000;
const tapeMaxRun = 4096;

function tapeFail(message) {
  throw new Error(`Replay ${message}`);
}

function tapeInteger(name, value, max) {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    tapeFail(`${name} must be an integer from 0 to ${max}`);
  }
  return value;
}

// Checks the type by tag so arrays from another realm (iframe, vm) also work.
function tapeArray(name, value, type) {
  if (!ArrayBuffer.isView(value) || value[Symbol.toStringTag] !== type) {
    tapeFail(`${name} must be a ${type}`);
  }
  return value;
}

export function worldHash(words) {
  tapeArray("hash input", words, "Uint32Array");
  let hash = 2166136261;
  for (let i = 0; i < words.length; i++) {
    hash = Math.imul(hash ^ words[i], 16777619) >>> 0;
  }
  return hash;
}

export class Tape {
  #seed;
  #magic;
  #profile;
  #length = 0;
  // Grow only on a new input run. A long pause fits in a handful of words
  // and all durations, including 4096 ticks, occupy the same number of bytes.
  #runs = new Uint32Array(128);
  #used = 0;

  constructor(seed, profile, version = 2) {
    if (version !== 1 && version !== 2) tapeFail("unsupported rules");
    this.#magic = version === 1 ? tapeV1 : tapeV2;
    this.#seed = tapeInteger("seed", seed, 0xffffffff);
    this.#profile = tapeInteger("profile", profile, tapeMaxProfile);
  }

  get length() {
    return this.#length;
  }

  // Records one tick. Returns false, recording nothing, once the tape is full.
  append(keys, x, y) {
    tapeInteger("keys", keys, tapeMaxKeys);
    tapeInteger("x", x, tapeMaxX);
    tapeInteger("y", y, tapeMaxY);
    if (this.#length >= tapeMaxTicks) return false;

    const runs = this.#runs;
    const event = x | (y << 10);
    const last = this.#used - 1;
    const extendsLast = last > 0 && runs[last - 1] === keys &&
      (runs[last] & tapeEventMask) === event && (runs[last] >>> 20) + 1 < tapeMaxRun;
    if (extendsLast) runs[last] += tapeRunUnit;
    else {
      if (this.#used === runs.length) {
        this.#runs = new Uint32Array(Math.min(tapeMaxTicks * 2, runs.length * 2));
        this.#runs.set(runs);
      }
      this.#runs[this.#used++] = keys;
      this.#runs[this.#used++] = event;
    }
    this.#length++;
    return true;
  }

  encode(world) {
    tapeArray("world", world, "Uint32Array");
    if (world.length !== tapeWorldWords) tapeFail(`world must have ${tapeWorldWords} words`);
    if (this.#length === 0) tapeFail("has no ticks to encode");

    const words = new Uint32Array(tapeHeaderWords + this.#used);
    words.set([this.#magic, this.#seed, this.#profile, this.#length, worldHash(world), 0]);
    words.set(this.#runs.subarray(0, this.#used), tapeHeaderWords);
    words[tapeChecksumWord] = worldHash(words);

    const view = new DataView(new ArrayBuffer(words.length * 4));
    words.forEach((word, i) => view.setUint32(i * 4, word, true));
    return new Uint8Array(view.buffer);
  }
}

// Reads little-endian words into a private copy, leaving the caller's bytes alone.
function tapeReadWords(bytes) {
  tapeArray("file", bytes, "Uint8Array");
  const size = bytes.byteLength;
  if (size < (tapeHeaderWords + 2) * 4) tapeFail("file is too short");
  if (size > tapeMaxBytes) tapeFail("file is too long");
  if (size % 8 !== 0) tapeFail("file ends with an incomplete run");
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  return Uint32Array.from({ length: size / 4 }, (_, i) => view.getUint32(i * 4, true));
}

// Validates every run and returns the tick at which each one ends (exclusive).
function tapeIndexRuns(words, length) {
  const ends = new Uint32Array((words.length - tapeHeaderWords) / 2);
  let total = 0;
  for (let run = 0; run < ends.length; run++) {
    const keys = words[tapeHeaderWords + run * 2];
    const packed = words[tapeHeaderWords + run * 2 + 1];
    if (keys > tapeMaxKeys) tapeFail(`run ${run} uses reserved key bits`);
    if ((packed & 0x3ff) > tapeMaxX) tapeFail(`run ${run} has x out of range`);
    if (((packed >>> 10) & 0x3ff) > tapeMaxY) tapeFail(`run ${run} has y out of range`);
    total += (packed >>> 20) + 1;
    if (total > length) tapeFail("runs exceed the tick count");
    ends[run] = total;
  }
  if (total !== length) tapeFail("runs do not fill the tick count");
  return ends;
}

export function openTape(bytes) {
  const words = tapeReadWords(bytes);
  const [magic, seed, profile, length, finalHash, checksum] = words;
  if (magic !== tapeV1 && magic !== tapeV2) tapeFail("file is not in RFR1 or RFR2 format");
  const version = magic === tapeV1 ? 1 : 2;
  words[tapeChecksumWord] = 0;
  if (worldHash(words) !== checksum) tapeFail("checksum does not match");
  if (profile > tapeMaxProfile) tapeFail("profile is out of range");
  if (length < 1 || length > tapeMaxTicks) tapeFail("tick count is out of range");

  const ends = tapeIndexRuns(words, length);
  const startOf = (run) => (run === 0 ? 0 : ends[run - 1]);
  let current = 0; // Last run read, so sequential playback rarely searches.

  function findRun(tick) {
    if (tick >= startOf(current)) {
      if (tick < ends[current]) return current;
      if (tick < ends[current + 1]) return current + 1;
    }
    let low = 0;
    let high = ends.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (tick < ends[middle]) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  function at(tick) {
    current = findRun(tapeInteger("tick", tick, length - 1));
    const word = tapeHeaderWords + current * 2;
    const packed = words[word + 1];
    return [words[word], packed & 0x3ff, (packed >>> 10) & 0x3ff];
  }

  return Object.freeze({ version, seed, profile, length, finalHash, at });
}
