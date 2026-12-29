// node --test tests/pixels/line.mjs
// A bad line keeps every byte and its order, takes as long as it was asked to, and breaks off when it should.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { connect, createServer } from "node:net"
import { test } from "node:test"
import { root } from "../../tools/pixels/build.mjs"
import { line } from "../connection/line.mjs"

process.chdir(root)

/** A server that sends everything back. */
async function echo() {
  const server = createServer(socket => { socket.on("error", () => {}); socket.pipe(socket) }).listen(0, "127.0.0.1")
  await once(server, "listening")
  return { server, at: `http://127.0.0.1:${server.address().port}` }
}
const reach = address => { const { hostname, port } = new URL(address); return connect(Number(port), hostname).setNoDelay(true) }

test("what goes in comes out, whole and in its order, however uneven the line is", async () => {
  const { server, at } = await echo(), way = await line(at, { delay: 40, uneven: 60 }), socket = reach(way.address), got = []
  socket.on("data", data => got.push(data))
  let sent = ""
  for (let i = 0; i < 300; i++) { const text = `${i} `; sent += text; socket.write(text); if (i % 3 === 0) await new Promise(done => setTimeout(done, 1)) }
  socket.end()
  await once(socket, "close")
  assert.equal(Buffer.concat(got).toString(), sent)
  way.close(); server.close()
})

test("much at once arrives whole, and the answer to it too when the visitor has already said its last", async () => {
  const body = Buffer.alloc(20 << 20, "0123456789abcde"), got = [], back = []
  const server = createServer({ allowHalfOpen: true }, there => there.on("data", data => got.push(data)).on("end", () => there.end(Buffer.concat(got)))).listen(0, "127.0.0.1")
  await once(server, "listening")
  const way = await line(`http://127.0.0.1:${server.address().port}`, { delay: 10, uneven: 10 }), socket = reach(way.address)
  socket.on("data", data => back.push(data)).end(body)
  await once(socket, "close")
  assert.ok(Buffer.concat(back).equals(body))
  way.close(); server.close()
})

test("there and back takes the delay, and never less", async () => {
  const { server, at } = await echo(), way = await line(at, { delay: 120 }), socket = reach(way.address), took = []
  for (let i = 0; i < 5; i++) { const from = performance.now(); socket.write("x"); await once(socket, "data"); took.push(performance.now() - from) }
  assert.ok(Math.min(...took) >= 117, took.join())
  assert.ok(took.sort((a, b) => a - b)[2] < 160, took.join())
  way.close(); server.close()
})

test("a computer that is busy leaves nothing behind", async () => {
  const { server, at } = await echo(), way = await line(at, { delay: 20 }), socket = reach(way.address)
  await once(socket, "connect")
  for (let i = 0; i < 20; i++) {
    socket.write("x")
    setImmediate(() => { for (const end = performance.now() + 15; performance.now() < end;); })
    assert.equal(await Promise.race([once(socket, "data").then(([data]) => String(data)), new Promise(done => setTimeout(done, 500, "nothing"))]), "x")
  }
  way.close(); server.close()
})

test("a cut line ends for both sides, and the next one opens", async () => {
  const { server, at } = await echo(), way = await line(at, { delay: 0, cut: 0.2 }), ends = []
  server.on("connection", socket => socket.on("close", () => ends.push("server")))
  for (let i = 0; i < 2; i++) {
    const socket = reach(way.address), from = performance.now()
    socket.on("error", () => {})
    await once(socket, "close")
    assert.ok(performance.now() - from >= 190)
  }
  await new Promise(done => setTimeout(done, 50))
  assert.equal(ends.length, 2)
  way.close(); server.close()
})

test("the command prints its address and refuses what is no number", async () => {
  const { server, at } = await echo(), way = await line(at, { delay: 20, uneven: 10 }), socket = reach(way.address)
  assert.match(way.said, /20 to 30 ms longer/)
  socket.write("hello")
  assert.equal(String((await once(socket, "data"))[0]), "hello")
  socket.destroy(); way.close(); server.close()
  const wrong = spawn("./rend", ["line", at, "--delay", "soon"])
  assert.equal(String((await once(wrong.stderr, "data"))[0]), "rend: --delay takes a whole number\n")
  assert.equal((await once(wrong, "exit"))[0], 1)
})

test("a line that goes still tells nobody, and the next one opens", async () => {
  const { server, at } = await echo(), way = await line(at, { delay: 0, still: 0.2 }), socket = reach(way.address), told = []
  server.on("connection", there => there.on("end", () => told.push("server")).on("close", () => told.push("server")))
  for (const event of ["end", "close", "error"]) socket.on(event, () => told.push(event))
  socket.write("a")
  assert.equal(String((await once(socket, "data"))[0]), "a")
  await new Promise(done => setTimeout(done, 300))
  socket.on("data", () => told.push("data"))
  socket.write("b")
  await new Promise(done => setTimeout(done, 200))
  assert.deepEqual(told, [])
  const next = reach(way.address)
  next.write("c")
  assert.equal(String((await once(next, "data"))[0]), "c")
  socket.destroy(); next.destroy(); way.close(); server.close()
})
