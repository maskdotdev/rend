// A server on the same page. Its reply belongs to the next tick.
export function connect({ deliver, onSend }) {
  const reply = new Uint32Array(1)
  window.server = { deliver, sent: 0, last: 0, first: null, reused: true }
  onSend((words, count) => {
    if (count !== 2) throw Error("Expected two words")
    const server = window.server
    server.first ??= words
    server.reused &&= server.first === words
    server.sent++
    server.last = words[0]
    reply[0] = words[0]
    deliver(16, reply)
  })
  deliver(16, reply)
}
