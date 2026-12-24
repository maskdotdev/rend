const RAW = 2 ** 31;
const LOW = 65536;
const SLOTS = 4096;

const below = (value, end) => Number.isInteger(value) && value >= 0 && value < end;

function check(ok, message) {
  if (!ok) throw new RangeError(`rans: ${message}`);
}

function cumulativeLimits(counts) {
  const limits = new Uint16Array(counts.length);
  const freqs = new Uint16Array(16);
  const gains = new Float64Array(16);
  for (let base = 0; base < counts.length; base += 16) {
    freqs.fill(1);
    for (let i = 0; i < 16; i++) gains[i] = counts[base + i];
    for (let left = SLOTS - 16; left > 0; left--) {
      let best = 0;
      for (let i = 1; i < 16; i++) if (gains[i] > gains[best]) best = i;
      freqs[best]++;
      gains[best] = counts[base + best] * Math.log2(1 + 1 / freqs[best]);
    }
    for (let i = 0, sum = 0; i < 16; i++) limits[base + i] = sum += freqs[i];
  }
  return limits;
}

export class Writer {
  #tables;
  #counts;
  #ops = new Uint32Array(LOW);
  #length = 0;

  constructor(tables) {
    check(below(tables, 2 ** 27 + 1), "invalid table count");
    this.#tables = tables;
    this.#counts = new Uint32Array(tables * 16);
  }

  #push(op) {
    if (this.#length === this.#ops.length) {
      const grown = new Uint32Array(this.#length * 2);
      grown.set(this.#ops);
      this.#ops = grown;
    }
    this.#ops[this.#length++] = op;
  }

  put(table, symbol) {
    check(below(table, this.#tables), "invalid table");
    check(below(symbol, 16), "invalid symbol");
    const op = table * 16 + symbol;
    this.#push(op);
    this.#counts[op]++;
  }

  bits(count, value) {
    check(below(count, 13), "invalid bit count");
    check(below(value, 1 << count), "invalid bit value");
    this.#push(RAW + count * 4096 + value);
  }

  finish() {
    const limits = cumulativeLimits(this.#counts);
    const words = new Uint16Array(this.#length);
    let at = words.length;
    let state = LOW;
    for (let i = this.#length - 1; i >= 0; i--) {
      const op = this.#ops[i];
      let scale = SLOTS;
      let freq = 1;
      let lower;
      if (op >= RAW) {
        scale = 1 << ((op >>> 12) & 15);
        lower = op & 4095;
      } else {
        lower = op & 15 ? limits[op - 1] : 0;
        freq = limits[op] - lower;
      }
      if (state >= (2 ** 32 / scale) * freq) {
        words[--at] = state;
        state = Math.floor(state / LOW);
      }
      state = Math.floor(state / freq) * scale + (state % freq) + lower;
    }

    const out = Buffer.alloc(4 * (this.#tables * 8 + 1 + Math.ceil((words.length - at) / 2)));
    let offset = 0;
    for (const limit of limits) offset = out.writeUInt16LE(limit, offset);
    offset = out.writeUInt32LE(state, offset);
    for (; at < words.length; at++) offset = out.writeUInt16LE(words[at], offset);
    return out;
  }
}

export class Reader {
  #buffer;
  #tables;
  #limits;
  #offset = 0;
  #state;

  constructor(buffer, tables) {
    check(Buffer.isBuffer(buffer), "expected a Buffer");
    check(below(tables, 2 ** 27 + 1), "invalid table count");
    check(buffer.length % 4 === 0 && buffer.length >= tables * 32 + 4, "invalid stream length");
    this.#buffer = buffer;
    this.#tables = tables;
    this.#limits = new Uint16Array(tables * 16);
    for (let i = 0, lower = 0; i < this.#limits.length; i++) {
      const upper = this.#word();
      check(upper > lower && ((i & 15) < 15 || upper === SLOTS), "invalid table limits");
      this.#limits[i] = upper;
      lower = (i & 15) < 15 ? upper : 0;
    }
    this.#state = buffer.readUInt32LE(this.#offset);
    this.#offset += 4;
    check(this.#state >= LOW, "invalid initial state");
  }

  #word() {
    check(this.#offset < this.#buffer.length, "truncated stream");
    const word = this.#buffer.readUInt16LE(this.#offset);
    this.#offset += 2;
    return word;
  }

  #advance(state) {
    this.#state = state < LOW ? state * LOW + this.#word() : state;
  }

  get(table) {
    check(below(table, this.#tables), "invalid table");
    const slot = this.#state & (SLOTS - 1);
    let i = table * 16;
    while (this.#limits[i] <= slot) i++;
    const lower = i & 15 ? this.#limits[i - 1] : 0;
    this.#advance((this.#state >>> 12) * (this.#limits[i] - lower) + slot - lower);
    return i & 15;
  }

  bits(count) {
    check(below(count, 13), "invalid bit count");
    const value = this.#state & ((1 << count) - 1);
    this.#advance(this.#state >>> count);
    return value;
  }

  finish() {
    check(this.#state === LOW, "invalid final state");
    if (this.#offset % 4 !== 0) check(this.#word() === 0, "nonzero padding");
    check(this.#offset === this.#buffer.length, "trailing data");
  }
}
