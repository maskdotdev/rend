// node tests/connection/faults.mjs [WORD]
// Puts one fault at a time into a copy of the module or of the server's rules. A check has to find each, or the checks prove
// nothing. The numbers are the seven things that a connection has to get right.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url)), PAGE = "platform/web/connection.mjs", CLOCK = "platform/web/clock.mjs", RULES = "examples/server/rules.mjs"

/** [what goes wrong, the check that finds it, the file, the text or texts, what stands there instead] */
const faults = [
  ["1 a page comes back although another one has the player", "twoPages", PAGE, "over = !!end;", "over = false;"],
  ["1 a page that comes back by itself takes the player", "tookWhileAsleep", PAGE, "page, take, session, heard", "page, take: true, session, heard"],
  ["1 the server lets every page take the player", "tookWhileAsleep", RULES, "player.page !== page && !take)", "false)"],
  ["2 a repeated request gets a new number", "askedWhileItBreaks", PAGE, "    one.sent ??= wall();", "    if (one.sent) one.n = ++last;\n    one.sent ??= wall();"],
  ["2 a request whose line broke is given up", "askedWhileItBreaks", PAGE, "one.sent && (!memory ||", "one.sent && (true ||"],
  ["2 only what was not sent yet goes out again", "lateFromTheOldLine", PAGE, "      else send(one);", "      else if (!one.sent) send(one);"],
  ["2 a request is repeated to a server that forgot", "forgetful", PAGE, "!memory || one.memory !== memory", "!memory"],
  ["2 a reloaded page gives the old requests its own name", "reloaded", PAGE, "list.push({ page, n: Number(n), left: true", "list.push({ page: `${page}x`, n: Number(n), left: true"],
  ["2 a doubled page says what the first one no longer needs", "doubled", PAGE, "one.left ? 0 : ", ""],
  ["2 a reloaded page forgets what it asked", "reloaded", PAGE, "store.setItem(key(one)", "store.nothing?.(key(one)"],
  ["2 the server does what it is asked each time", "askedWhileItBreaks", RULES, "if (!(n in book.answers)) {", "{"],
  ["2 the server does again what a late line brings", "lateFromTheOldLine", RULES, ["before.player = undefined", "if (n <= book.upto) return"], ["", "if (false) return"]],
  ["3 nobody notices a silent line", "silence", PAGE, "if (at >= line.limit) return lose(line);", "if (at >= line.limit) line.limit = Infinity;"],
  ["3 news hides that no ping is answered", "talksButNeverAnswers", PAGE, "Math.min(at + patience(), owed(mine))", "at + patience()"],
  ["3 the answer to another ping counts", "wrongPong", PAGE, "if (first !== mine.ping?.k) return;", "if (!mine.ping) return;"],
  ["3 a pong behind a lot of news comes too late", "latePong", PAGE, "ping.at + LONGEST *", "ping.at + PATIENCE *"],
  ["3 a long greeting never gets through", "longGreeting", PAGE, "(sure ? 1 : 2 ** Math.min(2, Math.max(0, tries - 1)))", "1"],
  ["3 a ping from before the page was away still counts", "resumes", PAGE, "    line.ping = undefined;\n    line.limit", "    line.limit"],
  ["5 a line that never answered was a good one", "neverAnswers", PAGE, "if (mine.sure && at", "if (at"],
  ["3 a sleep counts as silence", "sleepIsNoSilence", PAGE, "at - due > NAP || Math.abs(wall() - at - apart) > SET", "false"],
  ["3 a woken page trusts its old line", "diedInItsSleep", PAGE, "line.limit = at + SOON;", "line.limit = Infinity;\n    return watch();"],
  ["4 a page out of sight keeps its connection", "hourAway", PAGE, "if (away || !line) return;", "if (!line) return;"],
  ["4 the server waits for ever", "hourAway", RULES, "at - line.heard > silence", "false"],
  ["4 a page out of sight hangs up at once", "glance", PAGE, "if (away) cancel?.();", "if (away) { if (line) lose(line); cancel?.(); }"],
  ["4 a page out of sight comes back", "hourAway", PAGE, "if (over || away || line) return;\n    // Pages", "if (over || line) return;\n    // Pages"],
  ["4 a page that is seen again waits before it comes back", "hourAway", PAGE, "now() - woke < SOON + NAP ? 0 : ", ""],
  ["5 all pages come back together", "herd", PAGE, "use.random() * Math.min", "0.1 * Math.min"],
  ["5 a page never waits longer", "seldom", PAGE, "spread) * 2 ** tries", "spread)"],
  ["6 the page needs https", "withoutHttps", PAGE, 'Array.from(crypto.getRandomValues(new Uint32Array(4)), word => word.toString(36)).join("")', "crypto.randomUUID()"],
  ["7 the last answer sets the clock", "clock", CLOCK, "at - one.at < KEEP &&", "false &&"],
  ["7 the clock does not know that the page slept", "clock", PAGE, "clock.forget();", ""],
  ["7 the clock does not get used to another server", "clock", CLOCK, "seen = seen.slice(-1);", ""],
  ["steering waits in a line that is full", "narrow", PAGE, "const full = () => line.ping &&", "const full = () => false &&"],
  ["steering that comes late is taken", "steering", RULES, "time() - rest[0] <= LATE", "true"],
  ["an idle page looks four times a second", "quiet", PAGE, "if (away || !line) return;\n    const at = now();\n    due = Math.max(at, Math.min(", "if (away || !line) return;\n    const at = now();\n    due = Math.max(at, Math.min(at + 250, "],
  ["what a game does not take fills the memory", "takesNothing", PAGE, "> MOST", "> Infinity"],
  ["the page does not say what it heard", "goesOn", PAGE, 'if (kind === "say") heard++;', ""],
  ["the server forgets what it did not get through", "goesOn", RULES, "missed <= player.said.length", "true"],
  ["what comes before the welcome is lost", "stepByStep", PAGE, "put(mine.early, frame);", ";"],
  ["what comes before the welcome is not counted", "stepByStep", PAGE, "      heard++;\n      inbox.push(frame);", "      inbox.push(frame);"],
  ["nobody hears why the server hangs up", "saysWhyItHangsUp", PAGE, "speech.gone?.(code, reason)", "undefined"],
  ["the server does not hear that nobody looks", "saysWhoLooks", PAGE, 'if (line?.since !== undefined) line.tell(["away", away]);', ""],
  ["nor when the page left during the greeting", "saysWhoLooks", PAGE, 'if (away) mine.tell(["away", true]);', "if (away) ;"],
  ["a server that remembers less is asked again", "remembersLess", PAGE, "old = (given.keeps ?? DAY) / 2;", "old = DAY / 2;"],
  ["a game that cannot wait has to", "soonAgain", PAGE, "(tries ? Math.max(spread, BUSY) : spread) * 2 ** tries", "SPREAD * 2 ** tries"],
  ["nobody hears that steering was left out", "leftOut", PAGE, "for (const { done } of newest.values()) done(false);", ""],
  ["steering that was replaced never ends", "leftOut", PAGE, "newest.get(word)?.done(false);", ""],
  ["what waits goes out in the wrong order", "leftOut", PAGE, "?.done(false);\n    newest.delete(word);", "?.done(false);"],
  ["a translation that fails leaves the page stuck", "brokenSpeech", PAGE, "mine.tell = frame => attempt(() => speech.tell(frame));", "mine.tell = speech.tell;"],
  ["what comes too early is kept without end", "saidTooEarly", PAGE, "put(mine.early, frame);", "mine.early.push(frame);"],
  ["a page that left during the greeting goes on talking", "saysWhoLooks", PAGE, "    else ping();\n    if (line === mine)", "    ping();\n    if (line === mine)"],
  ["a page that is seen twice begins again", "saysWhoLooks", PAGE, ' || value === away) return;', ") return;"],
  ["a clock that is only told is nowhere", "onlyTells", CLOCK, "(wide < Infinity ? wide / 2 : 0)", "wide / 2"],
  ["a clock that is told often gets slow", "onlyTells", CLOCK, "at - last.at < 1000", "false"],
  ["two attempts at once", "againFromInside", PAGE, "if (over || away || line) return;", "if (over || away) return;"],
  ["a game without a wait hammers at the door", "soonAgain", PAGE, "(tries ? Math.max(spread, BUSY) : spread)", "spread"],
  ["a page whose line died in its sleep waits on top", "diedInItsSleep", PAGE, "now() - woke < SOON + NAP ? 0", "now() - woke < SOON ? 0"],
  ["steering waits as long as the line is full", "leftOut", PAGE, ["if (!late && full()) return;", "newest.values().next().value.since + LATE"], ["if (full()) return;", "at + BUSY"]],
  ["a full line wakes the phone", "leftOut", PAGE, "newest.values().next().value.since + LATE", "at + BUSY"],
  ["new steering overtakes what waits", "leftOut", PAGE, "        release();\n        if (line?.since === undefined) return LEFT;\n        if (!newest.size) return tell", "        return tell"],
  ["closing leaves steering without an end", "leftOut", PAGE, 'over = "closed";\n      drop();', 'over = "closed";\n      const mine = line; line = undefined; watch(); mine?.socket?.close();'],
  ["steering that fails on its way takes the page along", "brokenWhileItFlushes", PAGE, "        if (line?.since === undefined) return LEFT;\n", ""],
  ["a page out of sight goes on steering", "leftOut", PAGE, "    if (away) leave();\n", ""],
  ["a timer rings for steering that was said again", "leftOut", PAGE, "if (first || newest.size === 1) watch();", "if (newest.size === 1) watch();"],
  ["a slow server counts as silent", "patient", PAGE, "PATIENCE = 8000", "PATIENCE = 800"],
  ["a page that was refused tries again", "refused", PAGE, "over = !!end;", "over = false;"],
]

const only = process.argv[2], dir = mkdtempSync(join(root, ".rend/qa/faults-"))
let missed = 0
console.error = () => {} // the module says what a fault made of it
try {
  await Promise.all(faults.filter(([what]) => !only || what.includes(only)).map(async ([what, name, file, text, instead], i) => {
    const home = join(dir, String(i))
    for (const part of ["platform/web", "examples/server", "tests/connection"]) mkdirSync(join(home, part), { recursive: true })
    for (const one of [PAGE, CLOCK, RULES, "tests/connection/world.mjs", "tests/connection/checks.mjs"]) cpSync(join(root, one), join(home, one))
    let source = readFileSync(join(root, file), "utf8")
    for (const [at, part] of [text].flat().entries()) {
      if (source.split(part).length !== 2) throw Error(`${what}: '${part}' has to stand in ${file} once`)
      source = source.replace(part, () => [instead].flat()[at])
    }
    writeFileSync(join(home, file), source)
    const load = file => import(pathToFileURL(join(home, file)).href), [{ open }, { checks }] = await Promise.all([load(PAGE), load("tests/connection/checks.mjs")])
    let found
    try { await checks[name](open) } catch (error) { found = error.message.split("\n")[0].slice(0, 90) }
    if (!found) missed++
    console.log(`${found ? "found " : "MISSED"} ${what.padEnd(60)} ${name}: ${found ?? ""}`)
  }))
} finally { rmSync(dir, { recursive: true, force: true }) }
if (missed) process.exit(1)
