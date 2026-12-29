// WebSockets for Node, which only has the page's side of them. It takes text of up to 64 KiB, and everything goes in order.
import { createHash } from "node:crypto"

const MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11", MOST = 65_536
const CONTINUE = 0, TEXT = 1, BINARY = 2, CLOSE = 8, PING = 9, PONG = 10

function frame(kind, data) {
  const long = data.length > 65_535 ? 8 : data.length > 125 ? 2 : 0, head = Buffer.alloc(2 + long)
  head[0] = 128 | kind
  head[1] = long === 8 ? 127 : long ? 126 : data.length
  if (long === 8) head.writeBigUInt64BE(BigInt(data.length), 2)
  else if (long) head.writeUInt16BE(data.length, 2)
  return Buffer.concat([head, data])
}

/** Answers an `upgrade` of a Node server. `open({ send, close, waiting })` gets the new line and returns `hear(text)` and `lost()`. */
export function accept(request, socket, head, open) {
  const key = request.headers["sec-websocket-key"]
  if (request.headers.upgrade?.toLowerCase() !== "websocket" || !key) return socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")
  const answer = createHash("sha1").update(key + MAGIC).digest("base64")
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${answer}\r\n\r\n`)
  socket.setNoDelay(true).setTimeout(0)

  let rest = head, parts = [], length = 0, over = false
  const write = (kind, data) => { if (!over && socket.writable) socket.write(frame(kind, data)) }
  const { hear, lost } = open({
    send: text => write(TEXT, Buffer.from(text)),
    close() { write(CLOSE, Buffer.from([3, 232])); socket.end(); setTimeout(() => socket.destroy(), 1000).unref() },
    /** Bytes that the line has not taken yet. */
    waiting: () => socket.writableLength,
  })
  const end = () => { if (over) return; over = true; socket.destroy(); lost() }

  /** Takes one frame off the front, or says that there is none yet. */
  function next() {
    if (rest.length < 2) return false
    let size = rest[1] & 127, at = 2
    if (size === 126) { if (rest.length < 4) return false; size = rest.readUInt16BE(2); at = 4 }
    else if (size === 127) { if (rest.length < 10) return false; size = Number(rest.readBigUInt64BE(2)); at = 10 }
    if (!(rest[1] & 128) || size > MOST) throw Error("Not a frame of a page")
    if (rest.length < at + 4 + size) return false
    const mask = rest.subarray(at, at + 4), data = Buffer.from(rest.subarray(at + 4, at + 4 + size)), kind = rest[0] & 15
    for (let i = 0; i < size; i++) data[i] ^= mask[i & 3]
    const last = rest[0] & 128
    rest = rest.subarray(at + 4 + size)
    if (kind === CLOSE) { write(CLOSE, data.subarray(0, 2)); end() }
    else if (kind === PING) write(PONG, data)
    else if (kind === TEXT || kind === CONTINUE) {
      length += size
      if (parts.push(data) > 64 || length > MOST) throw Error("Too long")
      if (last) { const text = (parts.length > 1 ? Buffer.concat(parts) : data).toString(); parts = []; length = 0; hear(text) }
    } else if (kind === BINARY) throw Error("Only text")
    return !over
  }
  function read(data) {
    if (over) return
    rest = rest.length ? Buffer.concat([rest, data]) : data
    try { while (next()); } catch (error) { console.error(error.message); end() }
  }
  socket.on("data", read).on("end", end).on("close", end).on("error", end)
  read(Buffer.alloc(0))
}
