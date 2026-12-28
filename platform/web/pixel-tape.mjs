// Run-length encoded input recordings for games that draw pixels. The FNV-1a hashes
// catch corruption and simulation drift. They are not cryptographic and give no
// protection against deliberate tampering.
//
// tools/pixels/tape.mjs supplies the format. For web players it copies this function's
// source and writes each setting in place, so the body must read them as format.name
// and cannot use anything declared outside it.
export function pixelTape(format) {
  const magics = format.magics; // One for each version of the rules, oldest first.
  const magicWord = format.magicWord, seedWord = format.seedWord, profileWord = format.profileWord;
  const lengthWord = format.lengthWord, finalHashWord = format.finalHashWord;
  const checksumWord = format.checksumWord, headerWords = format.headerWords;
  const worldWords = format.words;
  const maxTicks = format.ticks;
  const maxBytes = (headerWords + maxTicks * 2) * 4;
  const maxKeys = format.keys;
  const maxProfile = format.profile;
  const maxX = format.width - 1;
  const maxY = format.height - 1;

  // Second word of a run: x, then y from yShift, then run length - 1 from runShift.
  const yShift = format.yShift, runShift = format.runShift;
  const xMask = (1 << yShift) - 1;
  const yMask = (1 << (runShift - yShift)) - 1;
  const eventMask = (1 << runShift) - 1;
  const runUnit = 1 << runShift;
  const maxRun = 1 << (32 - runShift);

  function fail(message) {
    throw new Error(`Replay ${message}`);
  }

  function integer(name, value, max) {
    if (!Number.isInteger(value) || value < 0 || value > max) {
      fail(`${name} must be an integer from 0 to ${max}`);
    }
    return value;
  }

  // Checks the type by tag so arrays from another realm (iframe, vm) also work.
  function array(name, value, type) {
    if (!ArrayBuffer.isView(value) || value[Symbol.toStringTag] !== type) {
      fail(`${name} must be a ${type}`);
    }
    return value;
  }

  function worldHash(words) {
    array("hash input", words, "Uint32Array");
    let hash = 2166136261;
    for (let i = 0; i < words.length; i++) {
      hash = Math.imul(hash ^ words[i], 16777619) >>> 0;
    }
    return hash;
  }

  class Tape {
    #seed;
    #magic;
    #profile;
    #length = 0;
    // Grow only on a new input run. A long pause fits in a handful of words
    // and every duration up to maxRun ticks occupies the same number of bytes.
    #runs = new Uint32Array(128);
    #used = 0;

    constructor(seed, profile, version = magics.length) {
      if (!Number.isInteger(version) || version < 1 || version > magics.length) fail("unsupported rules");
      this.#magic = magics[version - 1];
      this.#seed = integer("seed", seed, 0xffffffff);
      this.#profile = integer("profile", profile, maxProfile);
    }

    get length() {
      return this.#length;
    }

    // Records one tick. Returns false, recording nothing, once the tape is full.
    append(keys, x, y) {
      integer("keys", keys, maxKeys);
      if (keys & ~maxKeys) fail("reserved key bits");
      integer("x", x, maxX);
      integer("y", y, maxY);
      if (this.#length >= maxTicks) return false;

      const runs = this.#runs;
      const event = x | (y << yShift);
      const last = this.#used - 1;
      const extendsLast = last > 0 && runs[last - 1] === keys &&
        (runs[last] & eventMask) === event && (runs[last] >>> runShift) + 1 < maxRun;
      if (extendsLast) runs[last] += runUnit;
      else {
        if (this.#used === runs.length) {
          this.#runs = new Uint32Array(Math.min(maxTicks * 2, runs.length * 2));
          this.#runs.set(runs);
        }
        this.#runs[this.#used++] = keys;
        this.#runs[this.#used++] = event;
      }
      this.#length++;
      return true;
    }

    encode(world) {
      array("world", world, "Uint32Array");
      if (world.length !== worldWords) fail(`world must have ${worldWords} words`);
      if (this.#length === 0) fail("has no ticks to encode");

      const words = new Uint32Array(headerWords + this.#used);
      words[magicWord] = this.#magic;
      words[seedWord] = this.#seed;
      words[profileWord] = this.#profile;
      words[lengthWord] = this.#length;
      words[finalHashWord] = worldHash(world);
      words.set(this.#runs.subarray(0, this.#used), headerWords);
      words[checksumWord] = worldHash(words);

      const view = new DataView(new ArrayBuffer(words.length * 4));
      words.forEach((word, i) => view.setUint32(i * 4, word, true));
      return new Uint8Array(view.buffer);
    }
  }

  // Reads little-endian words into a private copy, leaving the caller's bytes alone.
  function readWords(bytes) {
    array("file", bytes, "Uint8Array");
    const size = bytes.byteLength;
    if (size < (headerWords + 2) * 4) fail("file is too short");
    if (size > maxBytes) fail("file is too long");
    if ((size - headerWords * 4) % 8 !== 0) fail("file ends with an incomplete run");
    const view = new DataView(bytes.buffer, bytes.byteOffset, size);
    return Uint32Array.from({ length: size / 4 }, (_, i) => view.getUint32(i * 4, true));
  }

  // Validates every run and returns the tick at which each one ends (exclusive).
  function indexRuns(words, length) {
    const ends = new Uint32Array((words.length - headerWords) / 2);
    let total = 0;
    for (let run = 0; run < ends.length; run++) {
      const keys = words[headerWords + run * 2];
      const packed = words[headerWords + run * 2 + 1];
      if (keys & ~maxKeys) fail(`run ${run} uses reserved key bits`);
      if ((packed & xMask) > maxX) fail(`run ${run} has x out of range`);
      if (((packed >>> yShift) & yMask) > maxY) fail(`run ${run} has y out of range`);
      total += (packed >>> runShift) + 1;
      if (total > length) fail("runs exceed the tick count");
      ends[run] = total;
    }
    if (total !== length) fail("runs do not fill the tick count");
    return ends;
  }

  function openTape(bytes) {
    const words = readWords(bytes);
    const seed = words[seedWord], profile = words[profileWord], length = words[lengthWord];
    const finalHash = words[finalHashWord], checksum = words[checksumWord];
    const version = magics.indexOf(words[magicWord]) + 1;
    if (!version) fail("file is not in " + format.names + " format");
    words[checksumWord] = 0;
    if (worldHash(words) !== checksum) fail("checksum does not match");
    if (profile > maxProfile) fail("profile is out of range");
    if (length < 1 || length > maxTicks) fail("tick count is out of range");

    const ends = indexRuns(words, length);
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
      current = findRun(integer("tick", tick, length - 1));
      const word = headerWords + current * 2;
      const packed = words[word + 1];
      return [words[word], packed & xMask, (packed >>> yShift) & yMask];
    }

    return Object.freeze({ version, seed, profile, length, finalHash, at });
  }

  return { Tape, openTape, worldHash };
}

// An optional tail after the ordinary runs. The high bit of the length announces it.
// Each occupied tick appears once, followed by its word count and the messages as Blood reads them.
// The last word counts the tail without itself. The checksum covers the whole file.
export function messageTape(base, format, opening) {
  const { worldHash } = base;
  const limit = format.messageLimit, size = format.messageWords, queue = format.queue;
  const length = format.lengthWord, check = format.checksumWord, header = format.headerWords;
  const flag = 0x80000000;
  const engine = format.engine;
  // The tail grows by whole blocks. Copying megabytes of it to a larger array would cost a picture.
  const room = format.first === 6 ? size + 4 : 1 << 16;

  function validate(data, start, end, tick) {
    if (format.first === 6 && (tick !== 0 || !data[start + 1])) throw Error("A save belongs only at the start of a recording.");
    let count = 0, seen = 0, first;
    for (let at = start; at < end;) {
      const kind = data[at], n = data[at + 1];
      let max = size;
      if (format.engineWords && kind < 16) {
        if (!engine[kind] || seen & 1 << kind) throw Error("Invalid engine message.");
        seen |= 1 << kind;
        max = engine[kind];
        if (kind === format.first) first = at;
      } else {
        if (kind < 16) throw Error("Replay needs a message kind of 16 or more.");
        if (++count > queue) throw Error("Replay has too many messages in one tick.");
      }
      if (end - at < 2 || n > max || n > end - at - 2) throw Error("Replay message is too long or incomplete.");
      at += n + 2;
    }
    return first;
  }

  class Tape extends base.Tape {
    #blocks = [];
    #used = 0;

    fits(n) {
      return this.length < format.ticks && (!n || this.#used + n + 2 <= limit);
    }

    append(keys, x, y, data, n = data?.length ?? 0) {
      if (n && (!(data instanceof Uint32Array) || !Number.isInteger(n) || n < 0 || n > data.length)) throw Error("Invalid message batch.");
      // A bot with --screen records its chosen stage even when it sends only keys.
      if (format.engineWords && opening && !this.length) {
        data = n ? new Uint32Array([...opening, ...data.subarray(0, n)]) : opening;
        n = data.length;
      }
      if (n) {
        validate(data, 0, n, this.length);
        if (!this.fits(n)) return false;
      }
      if (!super.append(keys, x, y)) return false;
      if (n) {
        let block = this.#blocks.at(-1);
        if (!block || block.used + n + 2 > block.data.length) {
          block = { data: new Uint32Array(Math.max(room, n + 2)), used: 0 };
          this.#blocks.push(block);
        }
        block.data[block.used++] = this.length - 1;
        block.data[block.used++] = n;
        for (let i = 0; i < n; i++) block.data[block.used++] = data[i];
        this.#used += n + 2;
      }
      return true;
    }

    encode(world) {
      const raw = super.encode(world);
      if (!this.#used) return raw;
      const words = new Uint32Array(raw.length / 4 + this.#used + 1);
      words.set(new Uint32Array(raw.buffer));
      words[length] |= flag;
      let at = raw.length / 4;
      for (const { data, used } of this.#blocks) {
        words.set(data.subarray(0, used), at);
        at += used;
      }
      words[words.length - 1] = this.#used;
      words[check] = 0;
      words[check] = worldHash(words);
      return new Uint8Array(words.buffer);
    }
  }

  function openTape(bytes) {
    if (bytes.byteLength < (header + 2) * 4 || !(bytes[length * 4 + 3] & 128)) return base.openTape(bytes);
    if (bytes.byteLength % 4 || bytes.byteLength > (header + format.ticks * 2 + limit + 1) * 4) throw Error("Invalid message file size.");
    const words = new Uint32Array(new Uint8Array(bytes).buffer);
    const checksum = words[check];
    words[check] = 0;
    if (worldHash(words) !== checksum) throw Error("Replay checksum does not match.");
    const used = words[words.length - 1], first = words.length - 1 - used;
    if (!used || used > limit || first < header + 2) throw Error("Invalid replay message block.");
    const runs = words.subarray(0, first);
    runs[length] ^= flag;
    runs[check] = worldHash(runs);
    const tape = base.openTape(new Uint8Array(words.buffer, 0, runs.byteLength));
    const offsets = new Uint32Array(tape.length);
    let last = -1, initial;
    for (let at = first; at < words.length - 1;) {
      const tick = words[at], n = words[at + 1];
      if (tick <= last || tick >= tape.length || !n || n > words.length - 3 - at) throw Error("Invalid replay message tick or length.");
      const start = validate(words, at + 2, at + 2 + n, tick);
      if (format.first && !tick && start) initial = words.slice(start, start + 2 + words[start + 1]);
      offsets[tick] = at;
      last = tick;
      at += n + 2;
    }
    return Object.freeze({ ...tape, first: initial, at(tick) {
      const input = tape.at(tick), at = offsets[tick];
      if (at) input.push(words.slice(at + 2, at + 2 + words[at + 1]));
      return input;
    } });
  }

  return { Tape, openTape, worldHash };
}
