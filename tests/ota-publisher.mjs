// Checks signing, history, withdrawal, damage, overlapping writers and process death.
// Usage: node --test --test-timeout=60000 tests/ota-publisher.mjs (Node 22.16 or later)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createPublicKey, verify } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { current, initPublisher, publish, withdraw } from '../tools/ota/publisher.mjs'

const ROLES = ['game', 'lake', 'atlas', 'material']
const text = value => new TextEncoder().encode(value)

function png(width, height, shade) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0])
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  const rows = Buffer.alloc((width * 4 + 1) * height, shade)
  for (let y = 0; y < height; y++) rows[y * (width * 4 + 1)] = 0
  return new Uint8Array(Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]))
}

// A valid module whose only content is a custom section, so each `n` has its own hash.
const files = n => ({
  game: Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, 3, 1, 0x6e, n),
  lake: png(8, 8, 1),
  atlas: png(1024, 512, 2),
  material: text(JSON.stringify({ water: 1, glow: 1, exposure: 1, hue: 0 })),
})

// Shares no file with `files`, so publishing it after them writes every object.
const otherFiles = n => ({
  game: files(n).game,
  lake: png(8, 8, 3),
  atlas: png(1024, 512, 4),
  material: text(JSON.stringify({ water: 2, glow: 1, exposure: 1, hue: 0 })),
})

async function publisher(t) {
  const parent = mkdtempSync(join(tmpdir(), 'rend-ota-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const dir = join(parent, 'feed')
  return { parent, dir, key: await initPublisher(dir) }
}

const history = dir => readdirSync(join(dir, 'history')).sort()
const headBytes = dir => new Uint8Array(readFileSync(join(dir, 'public', 'head.json')))
const object = (dir, manifest, role) => join(dir, 'public', 'objects', manifest.files[role].sha256)

function signedBy(key, head) {
  const { payload, signature } = JSON.parse(Buffer.from(head))
  const x = Buffer.from(key).toString('base64url')
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
  return verify(null, Buffer.from(payload, 'base64url'), publicKey, Buffer.from(signature, 'base64url'))
}

test('setup makes one private key pair and never replaces it', async t => {
  const { parent, dir, key } = await publisher(t)
  assert.equal(key.constructor, Uint8Array)
  assert.equal(key.length, 32)
  assert.deepEqual(new Uint8Array(readFileSync(join(dir, 'public.key'))), key)
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.equal(statSync(join(dir, 'private.pem')).mode & 0o777, 0o600)
  assert.equal(await current(dir), null)

  const pem = readFileSync(join(dir, 'private.pem'))
  await assert.rejects(initPublisher(dir), /already exists, and its keys are never replaced/)
  assert.deepEqual(readFileSync(join(dir, 'private.pem')), pem)
  mkdirSync(join(parent, 'empty'))
  await assert.rejects(initPublisher(join(parent, 'empty')), /already exists/)
  symlinkSync(join(parent, 'nowhere'), join(parent, 'link'))
  await assert.rejects(initPublisher(join(parent, 'link')), /already exists/)
})

test('a publication is signed, recorded and served', async t => {
  const { dir, key } = await publisher(t)
  const before = Date.now()
  const first = await publish(dir, files(1))
  assert.equal(first.previous, null)
  const { files: descriptors, expires, ...rest } = first.manifest
  assert.deepEqual(rest, {
    format: 1, title: 'wispwake', channel: 'internal', sequence: 1, action: 'update', shell: { min: 1, max: 2 },
    abi: 2, protocol: 1, save: 1, capabilities: ['material', 'sprites', 'wasm'],
  })
  assert.ok(expires >= before + 7 * 86_400_000 && expires <= Date.now() + 7 * 86_400_000)
  assert.ok(signedBy(key, first.head))
  assert.equal(first.head.constructor, Uint8Array)
  assert.deepEqual(headBytes(dir), first.head)
  assert.deepEqual(new Uint8Array(readFileSync(join(dir, 'history', '1.json'))), first.head)
  for (const role of ROLES) {
    assert.deepEqual(new Uint8Array(readFileSync(object(dir, first.manifest, role))), files(1)[role], role)
  }

  const options = { expires: 5, capabilities: ['lights', 'wasm'], shell: { min: 2, max: 2 }, save: 2, protocol: 3, abi: 4 }
  const second = await publish(dir, files(2), options)
  assert.deepEqual(second.previous, first.manifest)
  assert.deepEqual(second.manifest, { ...first.manifest, ...options, sequence: 2, files: second.manifest.files })
  assert.notEqual(second.manifest.files.game.sha256, descriptors.game.sha256)
  assert.deepEqual(second.manifest.files.lake, descriptors.lake)
  assert.deepEqual(await current(dir), { manifest: second.manifest, head: second.head })

  // Two games and one copy of everything they share. No key, history or draft is served.
  assert.deepEqual(readdirSync(join(dir, 'public')).sort(), ['head.json', 'objects'])
  const served = [first, second].flatMap(({ manifest }) => ROLES.map(role => manifest.files[role].sha256))
  assert.deepEqual(readdirSync(join(dir, 'public', 'objects')).sort(), [...new Set(served)].sort())
  for (const file of [join(dir, 'public', 'head.json'), ...served.map(hash => join(dir, 'public', 'objects', hash))]) {
    assert.ok(!readFileSync(file).includes('PRIVATE KEY'), file)
  }
})

test('invalid content and constraints change nothing', async t => {
  const { dir } = await publisher(t)
  const { head } = await publish(dir, files(1))
  const objects = readdirSync(join(dir, 'public', 'objects'))
  const { atlas, ...partial } = files(2)
  const cases = [
    [partial, {}, /atlas must be a Uint8Array/],
    [{ ...files(2), lake: 'text' }, {}, /lake must be a Uint8Array/],
    [{ ...files(2), frag: text('void main() {}') }, {}, /unknown file "frag"/],
    [{ ...files(2), game: new Uint8Array() }, {}],
    [{ ...files(2), material: text('{') }, {}],
    [{ ...files(2), material: text('{"water":1}') }, {}],
    [files(2), { expires: NaN }],
    [files(2), { capabilities: ['wasm', 'material'] }],
    [files(2), { capabilities: ['wasm', 'wasm'] }],
    [files(2), { shell: { min: 2, max: 1 } }],
    [files(2), { save: -1 }],
  ]
  for (const [content, options, message = Error] of cases) {
    await assert.rejects(publish(dir, content, options), message)
  }
  assert.deepEqual(headBytes(dir), head)
  assert.deepEqual(history(dir), ['1.json'])
  assert.deepEqual(readdirSync(join(dir, 'public', 'objects')), objects)
  assert.equal((await publish(dir, files(2))).manifest.sequence, 2)
})

test('later changes to the given bytes do not reach the release', async t => {
  const { dir } = await publisher(t)
  const given = files(1)
  const publishing = publish(dir, given)
  given.game.fill(0)
  const { manifest } = await publishing
  assert.deepEqual(new Uint8Array(readFileSync(object(dir, manifest, 'game'))), files(1).game)
})

test('a withdrawal signs an earlier release under a newer sequence', async t => {
  const { dir, key } = await publisher(t)
  await assert.rejects(withdraw(dir, 1), /cannot withdraw to 1, .* the served head 0/)
  const constraints = { shell: { min: 2, max: 2 }, capabilities: ['lights', 'wasm'], save: 2, protocol: 3, abi: 4 }
  const first = await publish(dir, files(1), constraints)
  const second = await publish(dir, files(2))
  for (const sequence of [0, -1, 1.5, 2, 3, '1.json', undefined]) {
    await assert.rejects(withdraw(dir, sequence), /cannot withdraw to/, String(sequence))
  }
  const back = await withdraw(dir, 1, { expires: 9 })
  assert.deepEqual(back.manifest, { ...first.manifest, sequence: 3, expires: 9, action: 'withdraw' })
  assert.deepEqual(back.previous, second.manifest)
  assert.ok(signedBy(key, back.head))
  assert.deepEqual(headBytes(dir), back.head)
  assert.deepEqual(history(dir), ['1.json', '2.json', '3.json'])
  assert.equal((await publish(dir, files(3))).manifest.sequence, 4)
})

test('a withdrawal refuses damaged content, and publishing it again repairs it', async t => {
  const { dir } = await publisher(t)
  const { manifest } = await publish(dir, files(1))
  const { head } = await publish(dir, files(2))
  const game = object(dir, manifest, 'game')
  const damage = [
    () => writeFileSync(game, files(2).game),
    () => writeFileSync(game, files(1).game.subarray(0, 9)),
    () => appendFileSync(game, 'x'),
    () => unlinkSync(game),
    () => symlinkSync(object(dir, manifest, 'lake'), game),
  ]
  for (const harm of damage) {
    harm()
    await assert.rejects(withdraw(dir, 1), error => error.message.includes(manifest.files.game.sha256))
  }
  assert.deepEqual(headBytes(dir), head)
  assert.deepEqual(history(dir), ['1.json', '2.json'])
  await publish(dir, files(1))
  assert.equal((await withdraw(dir, 1)).manifest.sequence, 4)
})

// The inode and times change if a file is replaced or written again, even with the same bytes.
function identity(path) {
  const { ino, mtimeNs, ctimeNs } = lstatSync(path, { bigint: true })
  return { ino, mtimeNs, ctimeNs }
}

// Lists each sync and rename that `work` makes, by path within `dir`.
async function traced(t, dir, work) {
  const steps = []
  const { open, rename } = fs
  const short = path => relative(dir, path)
  const mocks = [
    t.mock.method(fs, 'open', async (path, ...rest) => {
      const handle = await open(path, ...rest)
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        await sync()
        steps.push(`sync ${short(path)}`)
      }
      return handle
    }),
    t.mock.method(fs, 'rename', async (from, to) => {
      await rename(from, to)
      steps.push(`rename ${short(to)}`)
    }),
  ]
  syncBuiltinESMExports()
  try {
    await work()
  } finally {
    for (const mock of mocks) mock.mock.restore()
    syncBuiltinESMExports()
  }
  return steps
}

test('only changed content is written, and all of it is durable before the history and head', async t => {
  const { dir } = await publisher(t)
  const { manifest } = await publish(dir, files(1))
  const before = ROLES.map(role => identity(object(dir, manifest, role)))
  const placed = (name, folder) => ['sync draft', `rename ${name}`, `sync ${folder}`]
  const recorded = sequence => [
    'sync public/objects', ...placed(`history/${sequence}.json`, 'history'), ...placed('public/head.json', 'public'),
  ]

  let second
  const code = await traced(t, dir, async () => { second = await publish(dir, files(2)) })
  const game = `public/objects/${second.manifest.files.game.sha256}`
  assert.deepEqual(code, [...placed(game, 'public/objects'), ...recorded(2)])
  const same = await traced(t, dir, () => publish(dir, files(1)))
  assert.deepEqual(same, recorded(3))
  assert.deepEqual(ROLES.map(role => identity(object(dir, manifest, role))), before)
})

test('publishing repairs a damaged object and leaves the others alone', async t => {
  const { parent, dir } = await publisher(t)
  const { manifest } = await publish(dir, files(1))
  const { lake } = files(1)
  const path = object(dir, manifest, 'lake')
  const flipped = lake.slice()
  flipped[flipped.length >> 1] ^= 1
  const copy = join(parent, 'copy.png')
  writeFileSync(copy, lake)
  const replaceWith = make => () => {
    unlinkSync(path)
    make()
  }
  const damage = {
    'one flipped bit': () => writeFileSync(path, flipped),
    'a short file': () => writeFileSync(path, lake.subarray(0, -1)),
    'an empty file': () => writeFileSync(path, ''),
    'extra bytes': () => appendFileSync(path, 'x'),
    'a missing file': () => unlinkSync(path),
    'a link to the same bytes': replaceWith(() => symlinkSync(copy, path)),
    'a link to nothing': replaceWith(() => symlinkSync(join(parent, 'nowhere'), path)),
  }
  const others = ROLES.filter(role => role !== 'lake').map(role => object(dir, manifest, role))
  const before = [copy, ...others].map(identity)
  for (const [name, harm] of Object.entries(damage)) {
    harm()
    await publish(dir, files(1))
    assert.ok(lstatSync(path).isFile(), name)
    assert.deepEqual(new Uint8Array(readFileSync(path)), lake, name)
    assert.deepEqual([copy, ...others].map(identity), before, name)
  }
  assert.ok(!existsSync(join(parent, 'nowhere')))
})

test('a damaged record stops the publisher before it signs', async t => {
  const damage = {
    'a changed history entry': [dir => appendFileSync(join(dir, 'history', '1.json'), ' '), /history\/1\.json: /],
    'a missing history entry': [dir => unlinkSync(join(dir, 'history', '1.json')), /history\/1\.json is missing/],
    'a missing latest entry': [dir => unlinkSync(join(dir, 'history', '2.json')), /head\.json does not match history\/2/],
    'an unexpected history file': [dir => writeFileSync(join(dir, 'history', 'notes'), ''), /unexpected file/],
    'a renumbered entry': [dir => {
      writeFileSync(join(dir, 'history', '2.json'), readFileSync(join(dir, 'history', '1.json')))
    }, /history\/2\.json: it holds sequence 1/],
    'a changed head': [dir => writeFileSync(join(dir, 'public', 'head.json'), '{}'), /public\/head\.json: /],
    'a linked history': [dir => {
      renameSync(join(dir, 'history'), join(dir, 'moved'))
      symlinkSync(join(dir, 'moved'), join(dir, 'history'))
    }, /history is not a directory/],
    'an unfinished setup': [dir => unlinkSync(join(dir, 'public.key')), /ENOENT.*public\.key/],
  }
  for (const [name, [harm, message]] of Object.entries(damage)) {
    await t.test(name, async t => {
      const { dir } = await publisher(t)
      await publish(dir, files(1))
      await publish(dir, files(2))
      harm(dir)
      const objects = readdirSync(join(dir, 'public', 'objects'))
      await assert.rejects(publish(dir, files(3)), message)
      await assert.rejects(withdraw(dir, 1), message)
      assert.deepEqual(readdirSync(join(dir, 'public', 'objects')), objects)
      assert.ok(!existsSync(join(dir, 'history', '3.json')))
    })
  }
  await t.test('another key', async t => {
    const [{ dir }, other] = [await publisher(t), await publisher(t)]
    writeFileSync(join(dir, 'private.pem'), readFileSync(join(other.dir, 'private.pem')))
    await assert.rejects(publish(dir, files(1)), /private\.pem and public\.key are not a pair/)
  })
})

test('overlapping publications in one process are refused or ordered', async t => {
  const { dir } = await publisher(t)
  const results = await Promise.allSettled([1, 2, 3, 4, 5, 6].map(n => publish(dir, files(n))))
  const done = results.filter(result => result.status === 'fulfilled').map(result => result.value.manifest.sequence)
  for (const { reason } of results.filter(result => result.status === 'rejected')) {
    assert.match(reason.message, /is being published to/)
  }
  assert.ok(done.length >= 1)
  assert.deepEqual(done.sort(), done.map((_, i) => i + 1))
  assert.equal((await current(dir)).manifest.sequence, done.length)
  assert.equal(history(dir).length, done.length)
})

// Publishes `given` in another process that stops for good at its `stop`th rename.
async function stoppedWriter(t, dir, given, stop) {
  const content = Object.entries(given).map(([role, bytes]) => [role, Buffer.from(bytes).toString('base64')])
  const source = `
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    const { rename } = fs
    let left = ${stop}
    fs.rename = async (...paths) => {
      if (--left > 0) return rename(...paths)
      process.stdout.write('stopped')
      // The timer keeps the promise reachable. Otherwise collecting it would close the lock.
      return new Promise(resolve => setTimeout(resolve, 2 ** 31 - 1))
    }
    syncBuiltinESMExports()
    const { publish } = await import(${JSON.stringify(new URL('../tools/ota/publisher.mjs', import.meta.url).href)})
    const files = ${JSON.stringify(content)}.map(([role, text]) => [role, new Uint8Array(Buffer.from(text, 'base64'))])
    await publish(${JSON.stringify(dir)}, Object.fromEntries(files))
  `
  const args = [...process.execArgv, '--input-type=module', '-e', source]
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = once(child, 'exit')
  t.after(() => child.kill('SIGKILL'))
  const [output] = await Promise.race([once(child.stdout, 'data'), exited])
  assert.equal(String(output), 'stopped')
  return async () => {
    child.kill('SIGKILL')
    await exited
  }
}

test('a killed writer keeps the served head and never frees its sequence', async t => {
  const HISTORY = ROLES.length + 1
  for (let stop = 1; stop <= HISTORY + 1; stop++) {
    await t.test(`rename ${stop}`, async t => {
      const { dir } = await publisher(t)
      const first = await publish(dir, files(1))
      const kill = await stoppedWriter(t, dir, otherFiles(2), stop)
      await assert.rejects(publish(dir, files(3)), /is being published to/)
      await assert.rejects(withdraw(dir, 1), /is being published to/)
      assert.deepEqual(await current(dir), { manifest: first.manifest, head: first.head })
      await kill()

      const spent = stop > HISTORY ? 2 : 1
      assert.equal(history(dir).length, spent)
      // Every object needed its own rename, so the stops cover all six.
      const written = Math.min(stop - 1, ROLES.length)
      assert.equal(readdirSync(join(dir, 'public', 'objects')).length, ROLES.length + written)
      assert.deepEqual(await current(dir), { manifest: first.manifest, head: first.head })
      const next = await publish(dir, otherFiles(2))
      assert.equal(next.manifest.sequence, spent + 1)
      assert.deepEqual(next.previous, first.manifest)
      for (const role of ROLES) {
        assert.deepEqual(new Uint8Array(readFileSync(object(dir, next.manifest, role))), otherFiles(2)[role], role)
      }
      assert.ok(!existsSync(join(dir, 'draft')))
    })
  }
})
