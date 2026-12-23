import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { saveEvidence } from './evidence.mjs'
import { replay } from './replay.mjs'
import { IDLE, release, translate } from './actions.mjs'

const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

async function saveFrame(dir, receipt, target) {
  const folder = join(dir, '..', 'captures')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const { name, state, revision, id } = receipt
  const unique = randomBytes(4).toString('hex')
  const file = join(folder, `${name}-${revision}-t${state[1]}-${unique}.png`)
  if (name === 'native' || name === 'windows') {
    const prefix = name === 'windows' ? 'windows-' : ''
    await rename(join(dir, prefix + id + '.png'), file)
  } else {
    let bytes
    if (target.capture) bytes = await target.capture(id)
    else {
      const prefix = 'data:image/png;base64,'
      if (!receipt.png?.startsWith(prefix)) throw new Error(name + ' did not return a PNG.')
      bytes = Buffer.from(receipt.png.slice(prefix.length), 'base64')
    }
    if (!bytes.subarray(0, 8).equals(PNG)) throw new Error('Invalid screenshot from ' + name + '.')
    await writeFile(file, bytes, { flag: 'wx' })
  }
  delete receipt.png
  receipt.file = file
}

// All requests to a host run in order.
async function run(target, op, call, dir, manifest) {
  const send = body => target.request('call', body)
  let frame = await send(call)
  if (op === 'tap') frame = await send(release(call))
  if (op === 'capture') await saveFrame(dir, frame, target)
  if (op === 'verify') {
    const before = frame
    const step = { ...IDLE, paused: 1, ticks: 1, capture: 1, expected: before.state[1] }
    frame = await send(step)
    await saveFrame(dir, frame, target)
    if (frame.revision !== manifest.revision) throw new Error('Target has a different revision. Reload first.')
    const wasm = join(dir, manifest.game + '.wasm')
    const { file, ...after } = frame
    const recorded = { before, call: step, after }
    frame.proof = await replay(wasm, recorded)
    // Keep the inputs and the module next to the pixels so `live replay` works offline.
    await saveEvidence(file, wasm, { ...recorded, manifest, proof: frame.proof })
  }
  return frame
}

export async function drive(request, clients, dir, manifest) {
  const call = translate(request)
  const selected = clients.filter(t => request.target === 'all' || t.name.startsWith(request.target))
  if (!selected.length) throw new Error('No matching client. Check ./rend live status.')
  const replies = await Promise.allSettled(selected.map(t => run(t, request.op, call, dir, manifest)))
  const frames = [], errors = []
  replies.forEach((reply, i) => {
    if (reply.status === 'fulfilled') frames.push(reply.value)
    else errors.push(selected[i].name + ' — ' + reply.reason.message)
  })
  return errors.length ? { ok: false, error: errors.join('\n'), frames } : { ok: true, frames }
}
