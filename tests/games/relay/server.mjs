// A server on the same page. Its reply belongs to the next tick.
export function connect({ deliver, onSend, onRest, onTick }) {
  const reply = new Uint32Array(1)
  const server = window.server = { deliver, sent: 0, last: 0, first: null, reused: true, rests: [], ticks: 0, answer: true }
  onTick(() => { server.ticks++ })
  onRest(resting => {
    server.rests.push(resting)
    server.resting = resting
  })
  onSend((words, count) => {
    if (count !== 2) throw Error("Expected two words")
    server.first ??= words
    server.reused &&= server.first === words
    server.sent++
    server.last = words[0]
    if (server.resting || !server.answer) return
    reply[0] = words[0]
    deliver(16, reply)
  })
  deliver(16, reply)
}
