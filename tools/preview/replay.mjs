// Run freshly edited code in a worker. Even a non-returning guest must not
// block the editor, the last working game, or the server's control socket.
import { readFileSync } from 'node:fs'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { checkModule, verifyFrame } from './verify.mjs'

if (!isMainThread) {
  const { source, frame, gameName } = workerData
  const bytes = typeof source === 'string' ? readFileSync(source) : source
  parentPort.postMessage(frame ? verifyFrame(bytes, frame.before, frame.call, frame.after) : checkModule(bytes, gameName))
}

/** Verifies `frame`. Without one, plays the module as a new wispwake (the default) or fractara game. */
export function replay(source, frame, gameName) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { source, frame, gameName }, execArgv: [] })
    const timeout = setTimeout(() => {
      reject(new Error('Game did not finish the replay check in 5 seconds.'))
      worker.terminate()
    }, 5000)
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', code => {
      clearTimeout(timeout)
      reject(new Error('Replay worker exited without a receipt (' + code + ').'))
    })
  })
}
