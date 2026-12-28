// A server on the same page. The test holds its strings.
export function connect({ facts, onAsk, onRest, onTick, deliver }) {
  const server = window.harbor = { facts, deliver, asked: [], rests: [], tick: undefined }
  onRest(resting => server.rests.push(resting))
  onTick(() => server.tick?.())
  onAsk(request => { server.asked.push(request) })
}
