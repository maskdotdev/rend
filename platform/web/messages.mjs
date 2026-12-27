// The queue belongs to the page, so a pause, restart or replacement of Wasm cannot lose a delivery.
// The adapter sees neither the world's memory nor the queue. It may answer during onSend.
export function createMessages({ words, queue }, connect, fail) {
  const pending = new Uint32Array(queue * (words + 2)), request = new Uint32Array(words);
  let count = 0, used = 0, send, history, input, output;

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

  function start() {
    if (!connect) return;
    connect({ deliver, onSend });
    connect = null;
  }

  return {
    start,
    bind(buffer, at) {
      history = new Uint32Array(buffer, at + 32 * 4, 2 + words + pending.length);
      output = history.subarray(2, 2 + words);
      input = history.subarray(2 + words);
    },
    before(live, batch) {
      const data = live ? pending : batch, n = live ? used : batch?.length ?? 0;
      history[0] = n;
      for (let i = 0; i < n; i++) input[i] = data[i];
    },
    record(tape, keys, x, y, live, batch) {
      if (!tape.append(keys, x, y, live ? pending : batch, live ? used : batch?.length ?? 0)) {
        throw Error("The recording is full. Start a new run.");
      }
      if (!live) return;
      count = used = 0;
      start(); // the first player tick after a replay or demo
      const n = history[1];
      if (!n) return;
      if (!send) throw Error("The game sent a request. Register onSend in messages.adapter.");
      request.set(output);
      send(request, n);
    },
  };
}
