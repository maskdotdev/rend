// The queue belongs to the page, so a pause, restart or replacement of Wasm cannot lose a delivery.
// The adapter sees neither the world's memory nor the queue. It may answer during onSend.
export function createMessages({ words, queue }, connect, fail) {
  const pending = new Uint32Array(queue * (words + 2)), request = new Uint32Array(words);
  let count = 0, used = 0, send, history, input, output;
  let resting = false, notify, ticking;

  function refuse(reason) {
    const error = Error(reason);
    fail(error);
    throw error;
  }

  function deliver(kind, data) {
    if (!Number.isInteger(kind) || kind < 16 || kind > 0xffffffff) refuse("Use a message kind from 16 to 4294967295.");
    if (!(data instanceof Uint32Array) || data.length > words) refuse(`Send at most ${words} words in a Uint32Array.`);
    if (count === queue) refuse("The message queue is full. Slow the sender or increase messages.queue.");
    pending[used++] = kind;
    pending[used++] = data.length;
    pending.set(data, used);
    used += data.length;
    count++;
  }

  function onSend(handler) {
    if (send || typeof handler !== "function") refuse("Pass one function to onSend.");
    send = handler;
  }

  function onRest(handler) {
    if (notify || typeof handler !== "function") refuse("Pass one function to onRest.");
    notify = handler;
    notify(resting);
  }

  function onTick(handler) {
    if (ticking || typeof handler !== "function") refuse("Pass one function to onTick.");
    ticking = handler;
  }

  return {
    lost: false,
    length: 0,
    rest(value) {
      if (value === resting) return;
      resting = value;
      notify?.(value);
    },
    start() {
      if (!connect) return;
      connect({ deliver, onSend, onRest, onTick, room: () => queue - count });
      connect = null;
    },
    bind(buffer, at, room) {
      history = new Uint32Array(buffer, at + 32 * 4, room);
      output = history.subarray(2, 2 + words);
      input = history.subarray(2 + words);
    },
    before(live, batch) {
      if (live && !resting) ticking?.();
      const data = live ? pending : batch;
      const length = live ? used : batch?.length ?? 0;
      this.length = history[0] = length;
      for (let i = 0; i < length; i++) input[i] = data[i];
    },
    add(data, length) {
      for (let i = 0; i < length; i++) input[this.length + i] = data[i];
      history[0] = this.length += length;
    },
    append(tape, keys, x, y) {
      return tape.append(keys, x, y, input, this.length);
    },
    consumed() {
      count = used = 0;
    },
    dispatch() {
      const n = history[1];
      if (!n) return;
      if (!send) throw Error("The game sent a request. Register onSend in messages.adapter.");
      request.set(output);
      send(request, n);
    },
  };
}

// The game's own codec, for an adapter. Bytes go in and out as copies, so nobody outside gets a view of the module's memory.
// `module` gives the exports to use now, since a reload brings others. A codec that stops leaves its module broken, so `stopped`
// hears of it. Each call may have grown the memory, which `after` can look at.
export function createCodec({ input, output }, module, after, stopped) {
  let owner, at;
  return (operation, bytes) => {
    if (!Number.isInteger(operation) || operation < 0 || operation > 0xffffffff) throw Error("Use a codec operation from 0 to 4294967295.");
    if (!(bytes instanceof Uint8Array)) throw Error("Pass a Uint8Array to codec.");
    if (bytes.length > input) throw Error(`The codec got ${bytes.length} bytes and takes ${input}. Raise messages.codec.input or send less.`);
    const game = module();
    let used;
    try {
      if (owner !== game) {
        at = game.blood_alloc(input + output, 16) >>> 0;
        if (!at) throw Error("Could not allocate the codec.");
        owner = game;
      }
      new Uint8Array(game.memory.buffer, at, bytes.length).set(bytes);
      used = game.rend_codec(operation, at, bytes.length, at + input, output) >>> 0;
    } catch (error) {
      stopped(error);
      throw error;
    }
    after?.();
    if (used === 0xffffffff) return null;
    if (used > output) throw Error(`The codec returned more than the ${output} bytes of messages.codec.output.`);
    return new Uint8Array(game.memory.buffer, at + input, used).slice();
  };
}
