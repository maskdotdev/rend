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
