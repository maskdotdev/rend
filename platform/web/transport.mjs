// Carries bytes between a WebAssembly module and a server, over WebTransport or a WebSocket. It decides nothing. The module gives
// orders: which line to open, what to send, when to stop. It hears of everything that happens to a line, errors too, and what
// that means is its business. Lines and streams are numbers. platform/net/page/src/port.blood is the other side of this.
// Orders and events have the same parts: a kind, a line, a stream, a code and some bytes.
const SOCKET = 1, SESSION = 2, STREAM = 3, SEND = 4, FINISH = 5, RESET = 6, STOP = 7, LOOSE = 8, CLOSE = 9, DOOR = 10, NEWS = 11;
const OPENED = 1, ARRIVED = 2, HEARD = 3, ENDED = 4, BROKEN = 5, REFUSED = 6, MOVED = 7, SENT = 8, CLOSED = 9, FAILED = 10;
const STEP = 11, SAID = 12, REST = 13; // these and the last two orders are for a game in a room, packages/rooms/page/src/page.blood
const HEAD = 13, MOST = 1 << 16; // the parts before the bytes of an order, and the longest order
const NOTHING = new Uint8Array();
const written = text => new TextEncoder().encode(text), read = bytes => new TextDecoder().decode(bytes);

/** An error that carries the module's code to the other side of a stream. Older browsers want it in another form. */
function fault(streamErrorCode) {
  try {
    const error = new WebTransportError("", { streamErrorCode });
    if (error.streamErrorCode === streamErrorCode) return error;
  } catch { /* the older form follows */ }
  return new WebTransportError({ message: "", streamErrorCode });
}

/** `program` has what the module exports and `state` is its handle. Returns `tell` for events and `turn`, which carries out the
 *  orders that wait. Call it after everything else that the page asks of the module, and once in every picture. */
export function transport(program, state, look, news) {
  const lines = new Map(), at = program.blood_alloc(MOST, 16) >>> 0;
  let busy = false;

  function tell(kind, line, stream = 0, code = 0, bytes = NOTHING) {
    const size = bytes.byteLength, to = size && program.blood_alloc(size, 16) >>> 0;
    if (size && !to) throw Error("The module has no memory left for what arrived");
    new Uint8Array(program.memory.buffer, to, size).set(bytes);
    program.transport_event(state, kind, line, stream, code >>> 0, performance.now(), to, size);
    if (size) program.blood_free(to, size);
    carry();
  }

  function carry() {
    if (busy) return; // an event in the middle of an order. The loop below finds what it asks for
    busy = true;
    try {
      for (let size; (size = program.transport_order(state, at, MOST) >>> 0);) {
        const order = new Uint8Array(program.memory.buffer, at, size).slice(), head = new DataView(order.buffer);
        obey(order[0], head.getUint32(1, true), head.getUint32(5, true), head.getUint32(9, true), order.subarray(HEAD));
      }
    } finally { busy = false; look?.(); }
  }

  function obey(kind, n, stream, code, bytes) {
    const failed = error => tell(FAILED, n, stream, 0, written(String(error)));
    try {
      if (kind === SOCKET) lines.set(n, socket(n, read(bytes)));
      else if (kind === SESSION) lines.set(n, session(n, read(bytes.subarray(32 * code)), bytes.slice(0, 32 * code)));
      else if (kind === NEWS) news(bytes);
      else if (kind === DOOR) fetch(read(bytes), { method: "POST" }).then(async answer => tell(HEARD, 0, 0, answer.status, new Uint8Array(await answer.arrayBuffer()))).catch(failed);
      else if (lines.has(n)) lines.get(n)[kind](stream, code, bytes)?.catch(failed);
      else failed("This line is closed");
    } catch (error) { failed(error); }
  }

  function over(n, code, reason, clean) {
    lines.delete(n);
    tell(CLOSED, n, clean ? 1 : 0, code, written(reason));
  }

  function socket(n, url) {
    const ws = new WebSocket(url);
    let waits = 0;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => tell(OPENED, n);
    ws.onmessage = ({ data }) => tell(HEARD, n, 0, 0, typeof data === "string" ? written(data) : new Uint8Array(data));
    ws.onerror = () => tell(FAILED, n, 0, 0, written("The WebSocket broke")); // a browser says no more
    ws.onclose = event => over(n, event.code, event.reason, event.wasClean);
    return {
      [SEND](stream, code, bytes) { ws.send(bytes); waits += bytes.length; },
      [CLOSE](stream, code, bytes) { ws.close(code, read(bytes)); },
      look() { const gone = waits - ws.bufferedAmount; if (gone > 0) { waits -= gone; tell(SENT, n, 0, gone); } },
    };
  }

  /** `hashes` are the SHA-256 of certificates that no authority has signed, 32 bytes each. */
  function session(n, url, hashes) {
    const serverCertificateHashes = [];
    for (let i = 0; i < hashes.length; i += 32) serverCertificateHashes.push({ algorithm: "sha-256", value: hashes.slice(i, i + 32) });
    const wt = new WebTransport(url, hashes.length ? { serverCertificateHashes } : {}), outs = new Map(), ins = new Map();
    let theirs = 1 << 30, loose; // streams of the server get numbers from here on. The module gives smaller ones to its own
    const failed = error => tell(FAILED, n, 0, 0, written(String(error)));

    async function drain(reader, each) {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        each(value);
      }
    }
    function listen(stream, readable) {
      const reader = readable.getReader();
      ins.set(stream, reader);
      drain(reader, bytes => tell(HEARD, n, stream, 0, bytes)).then(() => tell(ENDED, n, stream),
        error => tell(BROKEN, n, stream, error.streamErrorCode, written(String(error)))).finally(() => ins.delete(stream));
    }
    function speak(stream, writable) {
      const writer = writable.getWriter();
      writer.closed.catch(error => tell(REFUSED, n, stream, error.streamErrorCode, written(String(error)))).finally(() => outs.delete(stream));
      return writer;
    }

    wt.closed.then(end => over(n, end.closeCode, end.reason, true), error => over(n, 0, String(error), false));
    wt.ready.then(() => {
      loose = (wt.datagrams.writable ?? wt.datagrams.createWritable()).getWriter();
      tell(OPENED, n, 0, wt.datagrams.maxDatagramSize);
      drain(wt.datagrams.readable.getReader(), bytes => tell(MOVED, n, 0, 0, bytes)).catch(failed);
      drain(wt.incomingUnidirectionalStreams.getReader(), readable => {
        tell(ARRIVED, n, ++theirs, 0);
        listen(theirs, readable);
      }).catch(failed);
      drain(wt.incomingBidirectionalStreams.getReader(), both => {
        outs.set(++theirs, speak(theirs, both.writable));
        tell(ARRIVED, n, theirs, 1);
        listen(theirs, both.readable);
      }).catch(failed);
    }).catch(failed);

    return {
      async [STREAM](stream, both) {
        const opening = both ? wt.createBidirectionalStream() : wt.createUnidirectionalStream();
        outs.set(stream, opening.then(made => {
          if (both) listen(stream, made.readable);
          return speak(stream, both ? made.writable : made);
        }));
        await opening;
      },
      async [SEND](stream, code, bytes) { await (await outs.get(stream)).write(bytes); tell(SENT, n, stream, bytes.length); },
      async [FINISH](stream) { await (await outs.get(stream)).close(); },
      async [RESET](stream, code) { await (await outs.get(stream)).abort(fault(code)); },
      async [STOP](stream, code) { await ins.get(stream).cancel(fault(code)); },
      async [LOOSE](stream, code, bytes) { await loose.write(bytes); tell(SENT, n, 0, bytes.length); },
      [CLOSE](stream, closeCode, bytes) { wt.close({ closeCode, reason: read(bytes) }); },
    };
  }

  return { tell, turn() { for (const line of lines.values()) line.look?.(); carry(); } };
}

/** What a game in a room has as its adapter. `play` returns its module, and `look` is called when that may have more memory. */
export const joinRoom = (play, look) => ({ deliver, onSend, onTick }) => {
  const program = play(), { tell, turn } = transport(program, program.rend_room(), look, bytes => deliver(16, new Uint32Array(bytes.slice().buffer)));
  onTick(() => { turn(); tell(STEP, 0); });
  onSend((words, n) => tell(SAID, 0, 0, 0, new Uint8Array(words.buffer, 0, 4 * n)));
  setInterval(tell, 250, REST, 0); // also while nobody looks
};
