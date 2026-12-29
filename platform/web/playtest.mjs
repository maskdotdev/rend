// Only pages of ./rend share carry this. It sends every run to the computer that served the page, as the recording that V
// would save, and lets the player mark a moment. It asks nothing and never touches the game's world.
const LATER = 15000; // ms between copies of an unfinished run, in case the page dies
const LONGEST = 216000; // inputs of a full recording. The game goes on without one
const CLOSING = 60000; // characters that a browser still sends for a page that is closing
export const SAYS = ["Fun", "Dull", "Unfair", "Confusing"];

const STYLE = `#mark { position: fixed; z-index: 3; left: calc(50% - 22px); width: 44px; height: 44px; border: 0; border-radius: 50%;
  background: #05091280; color: #ffedcc; font: 20px system-ui; opacity: .8; touch-action: manipulation; -webkit-tap-highlight-color: transparent }
#over { position: fixed; z-index: 4; inset: 0; display: grid; place-items: center; background: #05091280 }
#say { width: min(22em, 92vw); max-height: 96dvh; overflow: auto; padding: 1em; display: grid; grid-template-columns: 1fr 1fr; gap: 10px;
  background: #100f17; border: 1px solid #ffedcc40; border-radius: .8em }
#say > * { min-height: 48px; font: 600 16px system-ui; border-radius: .5em; border: 1px solid #ffedcc40; background: #ffedcc14; color: #ffedcc }
#say > p { grid-column: 1 / -1; min-height: 0; margin: 0; border: 0; background: none }
#say > input { grid-column: 1 / -1; padding: 0 .8em; font-weight: 400; user-select: text; -webkit-user-select: text }
#say > .back { grid-column: 1 / -1; background: none }`;

function base64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(text);
}

// The same browser, so that the runs of two people stay apart. It says nothing else about anyone.
function player() {
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  try {
    const known = localStorage.getItem("rend.player");
    if (/^[0-9a-f]{8}$/.test(known ?? "")) return known;
    localStorage.setItem("rend.player", fresh);
  } catch { /* storage may be blocked */ }
  return fresh;
}

/**
 * `length()` is the number of inputs recorded in this run and `encode()` its recording. `practicing()` says that the player
 * sees a practice that no recording holds. `hold(on)` stops and starts the game's clock.
 */
export function createWitness({ length, encode, practicing, hold }) {
  // A server that was started before the flag could move builds this page too, and names no place for it.
  const { game, rules, visit, pass, flag = "top-left" } = JSON.parse(document.getElementById("playtest").textContent);
  const who = player(), touch = matchMedia("(any-pointer: coarse)").matches, now = () => Math.round(performance.now());
  let keeping = true, run = 0, began = 0, last = 0, over = false, marks = [], error, full, sent = "", copies = 0;
  const waiting = new Map(); // the newest copy of each run that has not arrived

  function post(run) {
    const body = waiting.get(run), done = () => { if (waiting.get(run) === body) waiting.delete(run); };
    fetch(`/${game}/run`, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: body.length < CLOSING })
      .then(({ ok, status }) => {
        if (!ok) console.warn(`The run was not kept. The server answered ${status}.`);
        if (ok || status < 500) done(); // a refused copy would be refused again
      }, () => {}); // offline, so it goes out again later
  }

  // Some games record from the start, so a run counts from its first key.
  function send(left = false) {
    if (!keeping) return;
    const state = [run, length(), marks.length, left, !!error].join();
    if (!began || state === sent) return;
    sent = state;
    waiting.set(run, JSON.stringify({ visit, pass, run, copy: ++copies, rules, player: who, over, left, began, last, marks, tape: full ?? base64(encode()), ...(error && { error }),
      screen: { width: innerWidth, height: innerHeight, touch } }));
    post(run);
  }

  const app = document.getElementById("app"), style = document.createElement("style"), mark = document.createElement("button");
  style.textContent = STYLE;
  mark.id = "mark";
  mark.textContent = "⚑";
  mark.tabIndex = -1;
  mark.hidden = true;
  mark.ariaLabel = "Say something about this moment";
  // "top", or a corner such as "bottom-left".
  for (const side of flag.split("-")) mark.style[side] = `max(6px, env(safe-area-inset-${side}))`;
  if (flag.endsWith("right")) mark.style.left = "auto";
  app.append(style, mark);

  mark.onclick = () => {
    hold(true);
    mark.hidden = true;
    // It covers the whole page, so that no tap beside the panel reaches the game.
    const cover = document.createElement("div"), panel = document.createElement("div"), text = document.createElement("input");
    const close = () => {
      cover.remove();
      mark.hidden = false;
      hold(false);
    };
    const add = (kind, label, work) => {
      const element = document.createElement(kind);
      if (label) element.textContent = label;
      if (work) element.onclick = work;
      panel.append(element);
      return element;
    };
    cover.id = "over";
    panel.id = "say";
    cover.append(panel);
    cover.onkeydown = ({ key }) => { if (key === "Escape") close(); };
    add("p", "This moment was");
    for (const says of SAYS) add("button", says, () => {
      marks.push({ at: length(), says, ...(practicing() && { practice: true }), ...(text.value.trim() && { text: text.value.trim() }) });
      close();
      send();
    });
    text.placeholder = "Why, if you like";
    text.maxLength = 200;
    panel.append(text);
    add("button", "Back to the game", close).className = "back";
    app.append(cover);
  };

  setInterval(() => {
    for (const run of waiting.keys()) post(run);
    if (!document.hidden) send();
  }, LATER);
  const leave = () => send(true);
  document.addEventListener("visibilitychange", () => { if (document.hidden) leave(); });
  addEventListener("pagehide", leave);

  return {
    /** A new recording starts. */
    begin() {
      keeping = true;
      run++;
      began = last = 0;
      over = false;
      marks = [];
      error = full = undefined;
      mark.hidden = true;
    },
    /** End this copy before even attempting a tick that contains text. */
    private() {
      send(true);
      keeping = false;
      mark.hidden = true;
    },
    /** An input with these keys was recorded. `ended` says that it ended the run. */
    played(keys, ended) {
      if (!keeping) return;
      last = now();
      if (keys && !began) {
        began = last;
        mark.hidden = false;
      }
      if (length() === LONGEST) full = base64(encode()); // the world moves on and no longer fits the recording
      if (!ended) return;
      over = true;
      send();
    },
    /** Save the last matching world before a batch too large for the recording. */
    seal() {
      if (keeping) full ??= base64(encode());
    },
    /** The game had to stop. Every later copy says so too. */
    stopped(cause) {
      error = String(cause?.message ?? cause).slice(0, 500);
      send();
    },
  };
}
