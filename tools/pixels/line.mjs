// Runs `./rend line`. A way to a server that is as long, uneven and unreliable as a phone's, for the connection that a page's
// adapter keeps. It passes bytes on and reads none of them, so it is the same for every protocol and every client.
import { once } from "node:events"
import { connect, createServer } from "node:net"
import { PassThrough, Transform } from "node:stream"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

const usage = `Usage: ./rend line SERVER [--delay MS] [--uneven MS] [--cut SECONDS] [--still SECONDS]
                         [--host ADDRESS] [--port N]

Open another address for SERVER, such as http://127.0.0.1:4000, with a bad connection in between. Point your adapter at it.

  --delay MS      how much longer there and back takes together (default 80)
  --uneven MS     up to this much more, different each time. What comes later waits for it, as on a real line (default 0)
  --cut SECONDS   break every connection off after this long, without a word to either side
  --still SECONDS after this long nothing passes anymore, and nobody is told. So ends a line that a phone has lost
  --host ADDRESS  an address of this computer that a phone can reach (default 127.0.0.1)
  --port N        a port that stays the same
`

/** A stream that passes everything on in its order, `delay` ms later and up to `uneven` more. */
export function later(delay, uneven = 0) {
  if (!delay && !uneven) return new PassThrough()
  const waiting = []
  let last = 0
  // A timer counts from when its turn of the loop began, so after a busy one it rings early and has to be wound again.
  const pass = () => {
    while (waiting.length && waiting[0].due <= performance.now()) waiting.shift().go()
    if (waiting.length) setTimeout(pass, waiting[0].due - performance.now())
  }
  const put = go => {
    last = Math.max(last, performance.now() + delay + uneven * Math.random())
    if (waiting.push({ due: last, go }) === 1) setTimeout(pass, last - performance.now())
  }
  return new Transform({ transform(chunk, _, done) { put(() => this.push(chunk)); done() }, flush: put })
}

/** Joins two open sockets by a line. One side may hang up while its last words are still on their way, so both need
 *  `allowHalfOpen`. Returns what breaks it off, and calls `over` once when it is over. With `silent` the line only stops, and
 *  neither side can tell. */
export function span(near, far, { delay = 0, uneven = 0 }, over = () => {}) {
  let left = 2
  const end = silent => {
    if (silent === true) { for (const socket of [near, far]) socket.unpipe().pause(); return }
    if (left > 0) over()
    left = 0
    near.destroy()
    far.destroy()
  }
  for (const socket of [near, far]) socket.setNoDelay(true).on("error", end).on("close", () => { if (left > 0 && !--left) over() })
  near.pipe(later(delay / 2, uneven / 2)).pipe(far)
  far.pipe(later(delay / 2, uneven / 2)).pipe(near)
  return end
}

/** Opens the line for all who come. `cut()` breaks off everyone who is connected now, and `cut(true)` without a word. */
export async function line(server, { delay = 80, uneven = 0, cut = 0, still = 0, host = "127.0.0.1", port = 0 } = {}) {
  const { hostname, port: there, protocol } = new URL(server), open = new Set()
  if (protocol !== "http:" && protocol !== "ws:") throw Error("The server's address has to begin with http:// or ws://")
  const door = createServer({ allowHalfOpen: true }, near => {
    const far = connect({ port: Number(there || 80), host: hostname, allowHalfOpen: true })
    const end = span(near, far, { delay, uneven }, () => { clearTimeout(timer); open.delete(end) }), timer = cut || still ? setTimeout(end, (cut || still) * 1000, !cut) : undefined
    open.add(end)
  }).listen(port, host)
  await once(door, "listening")
  const breakAll = silent => { for (const end of [...open]) end(silent) }
  return { address: `${protocol}//${host}:${door.address().port}`, cut: breakAll, close() { door.close(); breakAll() } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fail = message => { process.stderr.write(`rend: ${message}\n`); process.exit(1) }
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { delay: { type: "string" }, uneven: { type: "string" }, cut: { type: "string" }, still: { type: "string" }, host: { type: "string" }, port: { type: "string" }, help: { type: "boolean", short: "h" } } })
    if (values.help || positionals.length !== 1) { process.stdout.write(usage); process.exit(values.help ? 0 : 1) }
    const { host, ...counts } = values, numbers = Object.fromEntries(Object.entries(counts).map(([name, text]) => [name, /^\d+$/.test(text) ? Number(text) : fail(`--${name} takes a whole number`)]))
    const { address } = await line(positionals[0], { ...numbers, ...host && { host } }), { delay = 80, uneven = 0, cut, still } = numbers
    console.log(`${address}/ leads to ${positionals[0]}, ${delay}${uneven ? ` to ${delay + uneven}` : ""} ms longer there and back${cut ? `, and breaks off after ${cut} s` : still ? `, and stops without a word after ${still} s` : ""}. Ctrl-C closes it.`)
  } catch (error) { fail(error.message) }
}
