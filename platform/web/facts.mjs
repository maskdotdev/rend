// The page's side of a rend.Server. An adapter says what is true now. Before a tick Blood compares that with the world itself and
// makes one message of the difference, so nothing here remembers what was sent. engine/src/server.blood has the layout.
const TURN = 0, USED = 1;

/** Where the session's part begins in the history, and what the adapter wants within it. */
export function layout({ history, pictures, messages: { server } }) {
  const flags = 2 + server.asks;
  let at = flags + server.facts.length;
  const facts = server.facts.map((fact, i) => {
    const own = { ...fact, flag: flags + i, at };
    at += (fact.rows || 1) * fact.wide;
    return own;
  });
  return { at: history - (pictures?.places ?? 0) - server.part, facts };
}

/** Writes the rows that have room into `data` and returns how many there are. A fact that is no list has one. */
export function writeFact({ name, rows, wide }, value, data) {
  const bad = why => { throw Error(`facts.${name}.set needs ${why}.`); };
  const flat = value instanceof Uint32Array;
  if (!flat && !Array.isArray(value)) bad(rows ? "an array of rows" : `an array of ${wide} whole numbers`);
  if (flat && rows) {
    if (value.length % wide) bad(`${wide} words for each row`);
    data.set(value.length > data.length ? value.subarray(0, data.length) : value);
    return value.length / wide;
  }
  const count = rows ? Math.min(value.length, rows) : 1;
  for (let i = 0, at = 0; i < count; i++) {
    const row = rows ? value[i] : value;
    if (row?.length !== wide) bad(`${wide} words${rows ? ` in row ${i}` : ""}, got ${row?.length}`);
    for (let j = 0; j < wide; j++, at++) {
      const word = row[j], bits = word >>> 0;
      data[at] = bits;
      if (bits !== word && (bits | 0) !== word) bad(`whole numbers from -2147483648 to 4294967295, got ${word}${rows ? ` in row ${i}` : ""}`);
    }
  }
  return rows ? value.length : 1;
}

/** `compare` calls rend_facts, which adds the message to the batch and returns its length. */
export function createServer(project, adapter, fail, compare) {
  const { at, facts } = layout(project), named = {};
  let history, hear, deliver, run = 0;
  let fresh = false; // whether a fact was set since the last tick
  let turn, before, sent; // the world counts how often facts came, so another number means that this is another world

  for (const fact of facts) {
    named[fact.name] = { set(value) {
      fact.data ??= new Uint32Array((fact.rows || 1) * fact.wide);
      try { fact.total = writeFact(fact, value, fact.data); }
      catch (error) { fail(error); throw error; }
      fact.fresh = fresh = true;
    } };
  }

  function onAsk(handler) {
    if (hear || typeof handler !== "function") throw Error("Pass one function to onAsk.");
    hear = handler;
  }

  return {
    connect: adapter && (link => {
      deliver = link.deliver;
      adapter({ ...link, facts: named, onAsk });
    }),
    bind(buffer, start) { history = new Uint32Array(buffer, start, project.history); },
    // Another run numbers its requests anew.
    open() {
      run++;
      turn = undefined;
    },
    queue(messages) {
      before = history[at + TURN];
      sent = 0;
      if (!fresh && before === turn) return;
      let some = false;
      for (const fact of facts) {
        if (!fact.data || !fact.fresh && before === turn) continue;
        const used = Math.min(fact.total, fact.rows || 1) * fact.wide;
        history.set(used < fact.data.length ? fact.data.subarray(0, used) : fact.data, at + fact.at);
        history[at + fact.flag] = fact.total + 1;
        some = true;
      }
      if (some) messages.length += sent = compare();
    },
    // The tick has taken the batch.
    consumed() {
      turn = before + (sent ? 1 : 0) >>> 0;
      if (!fresh) return;
      fresh = false;
      for (const fact of facts) fact.fresh = false;
    },
    dispatch() {
      const end = at + 2 + history[at + USED];
      for (let i = at + 2; i < end;) {
        const count = history[i] & 0x7fffffff, number = history[i + 1], own = run;
        if (!hear) throw Error("The game asked for something. Register onAsk in messages.adapter.");
        const request = { run, number, latest: history[i] >>> 31 === 1, words: history.slice(i + 2, i + 2 + count),
          answer(kind, words = []) {
            if (own !== run) return false;
            deliver(kind, Uint32Array.of(number, ...words));
            return true;
          } };
        i += 2 + count;
        hear(request);
      }
    },
    // Why the world refused a tick, or a number that says nothing.
    lost: () => history[at + USED],
  };
}
