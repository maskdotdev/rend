// Checks update manifests, signatures and files against real Web Crypto, with a key made for each run.
// Usage: node --test tests/ota-manifest.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  MAX_HEAD, ROLES, checkManifest, checkTarget, parseMaterial, sha256, verifyFile, verifyHead,
} from '../platform/updates/manifest.mjs'

const MiB = 1024 * 1024
const PROFILE = {
  title: 'wispwake', channel: 'internal', shell: 1, abi: 2, protocol: 1, save: 1,
  capabilities: ['material', 'sprites', 'wasm'],
}
const file = (digit, size) => ({ sha256: digit.repeat(64), size })
const sample = (changes = {}) => ({
  format: 1, title: 'wispwake', channel: 'internal', sequence: 1, expires: 1800000000000, action: 'update',
  shell: { min: 1, max: 2 }, abi: 2, protocol: 1, save: 1, capabilities: ['material', 'sprites', 'wasm'],
  files: { game: file('a', 100), lake: file('b', 200), atlas: file('c', 300), material: file('d', 40) },
  ...changes,
})
const without = name => {
  const { [name]: _, ...rest } = sample()
  return rest
}

const utf8 = text => new TextEncoder().encode(text)
const base64url = bytes => Buffer.from(bytes).toString('base64url')
const makeKey = async () => {
  const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  return { raw: new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)), privateKey }
}
const owner = await makeKey()
const sign = async (bytes, { privateKey } = owner) =>
  new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, bytes))
const envelope = (payload, signature) => JSON.stringify({ payload, signature })
/// A correctly signed head around any payload, so only the payload can be at fault.
const seal = async (payload, key) => {
  const bytes = typeof payload === 'string' ? utf8(payload) : payload
  return utf8(envelope(base64url(bytes), base64url(await sign(bytes, key))))
}
const head = (manifest, key) => seal(JSON.stringify(manifest), key)

const describe = bytes => ({ sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length })
const verify = (role, bytes) => verifyFile(role, describe(bytes), bytes)

/// Header and end chunk only. The module never decodes pixels.
function png(width, height) {
  const bytes = new Uint8Array(45)
  bytes.set(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  bytes.set(Buffer.from('0000000049454e44ae426082', 'hex'), 33)
  return bytes
}
const WASM = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0)

test('sha256 matches a published vector and respects a view\'s bounds', async () => {
  const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  assert.equal(await sha256(utf8('abc')), abc)
  assert.equal(await sha256(utf8('xabcx').subarray(1, 4)), abc)
})

test('a signed head returns its manifest', async () => {
  assert.deepEqual(await verifyHead(await head(sample()), owner.raw), sample())
  const withdrawal = sample({ action: 'withdraw', sequence: Number.MAX_SAFE_INTEGER })
  assert.deepEqual(await verifyHead(await head(withdrawal), owner.raw), withdrawal)
})

test('expiry and compatibility do not decide authenticity', async () => {
  const other = sample({
    title: 'fractara', channel: 'beta', expires: 1, shell: { min: 7, max: 9 }, abi: 3, protocol: 4, save: 2,
    capabilities: ['lights'],
  })
  assert.deepEqual(await verifyHead(await head(other), owner.raw), other)
})

test('a changed payload, signature or key is refused', async () => {
  const mismatch = /signature does not match/
  const payload = utf8(JSON.stringify(sample()))
  const signature = await sign(payload)
  const changed = utf8(JSON.stringify(sample({ sequence: 2 })))
  await assert.rejects(verifyHead(utf8(envelope(base64url(changed), base64url(signature))), owner.raw), mismatch)
  for (const at of [0, 31, 32, 63]) {
    const bad = signature.slice()
    bad[at] ^= 1
    await assert.rejects(verifyHead(utf8(envelope(base64url(payload), base64url(bad))), owner.raw), mismatch)
  }
  const stranger = await makeKey()
  await assert.rejects(verifyHead(await head(sample(), stranger), owner.raw), mismatch)
  await assert.rejects(verifyHead(await head(sample()), stranger.raw), mismatch)
})

test('the signature is checked before the payload is read', async () => {
  const stranger = await makeKey()
  await assert.rejects(verifyHead(await seal('not json', stranger), owner.raw), /signature does not match/)
  await assert.rejects(verifyHead(await seal('not json'), owner.raw), /manifest is not valid JSON/)
})

test('only the exact envelope is accepted', async () => {
  const good = new TextDecoder().decode(await head(sample()))
  const { payload, signature } = JSON.parse(good)
  // 64 bytes leave four unused bits in the last character. Changing them keeps the same signature.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const loose = signature.slice(0, -1) + alphabet[alphabet.indexOf(signature.at(-1)) + 1]
  assert.deepEqual(Buffer.from(loose, 'base64url'), Buffer.from(signature, 'base64url'))

  const cases = [
    [good + '\n', /head is not canonical/],
    [' ' + good, /head is not canonical/],
    ['\ufeff' + good, /head is not valid JSON/],
    [JSON.stringify({ signature, payload }), /head is not canonical/],
    [JSON.stringify({ payload, signature, extra: 1 }), /head is not canonical/],
    [good.replace('{', '{"payload":"e30",'), /head is not canonical/],
    [good.slice(0, -1), /head is not valid JSON/],
    ['null', /head must be an object/],
    ['[]', /head must be an object/],
    ['{}', /must have a payload and a signature/],
    [envelope(1, signature), /must have a payload and a signature/],
    [envelope(payload, null), /must have a payload and a signature/],
    [envelope(payload, signature + '=='), /signature is not canonical base64url/],
    [envelope(payload, loose), /signature is not canonical base64url/],
    [envelope(payload, '+' + signature.slice(1)), /signature is not canonical base64url/],
    [envelope(payload, ' ' + signature), /signature is not canonical base64url/],
    [envelope(payload, '!' + signature.slice(1)), /signature is not base64url/],
    [envelope(payload, base64url(new Uint8Array(63))), /signature must be 64 bytes/],
    [envelope(payload, ''), /signature must be 64 bytes/],
  ]
  for (const [text, message] of cases) {
    await assert.rejects(verifyHead(utf8(text), owner.raw), message, text.slice(0, 40))
  }
})

test('a head has a size limit and must be UTF-8 bytes', async () => {
  await assert.rejects(verifyHead(new Uint8Array(0), owner.raw), /head is 0 bytes, expected 1 to 16384/)
  await assert.rejects(verifyHead(new Uint8Array(MAX_HEAD + 1), owner.raw), /head is 16385 bytes/)
  await assert.rejects(verifyHead(new Uint8Array(MAX_HEAD).fill(0x5b), owner.raw), /head is not valid JSON/)
  await assert.rejects(verifyHead(Uint8Array.of(0x22, 0xff, 0x22), owner.raw), /head is not valid UTF-8/)
  await assert.rejects(verifyHead('{}', owner.raw), /head must be a Uint8Array/)
  await assert.rejects(verifyHead(await seal(Uint8Array.of(0xff)), owner.raw), /manifest is not valid UTF-8/)
})

test('the public key must be 32 raw bytes', async () => {
  const bytes = await head(sample())
  for (const key of [undefined, 'a'.repeat(32), new Uint8Array(31), new Uint8Array(33), new ArrayBuffer(32)]) {
    await assert.rejects(verifyHead(bytes, key), /public key must be 32 raw bytes/)
  }
})

test('a signed manifest must be canonical JSON', async () => {
  const json = JSON.stringify(sample())
  const cases = [
    JSON.stringify(sample(), null, 1),
    json + '\n',
    json.replace('"sequence":1', '"sequence":1.0'),
    json.replace('"sequence":1', '"sequence":9,"sequence":1'),
    json.replace('"title"', '"\\u0074itle"'),
  ]
  for (const text of cases) {
    assert.notEqual(text, json)
    await assert.rejects(verifyHead(await seal(text), owner.raw), /manifest is not canonical/, text)
  }
})

test('a manifest has exactly the known keys', async () => {
  assert.equal(checkManifest(sample()).title, 'wispwake')
  for (const name of Object.keys(sample()).filter(name => name !== 'format')) {
    assert.throws(() => checkManifest(without(name)), new RegExp(`manifest is missing ${name}`))
  }
  assert.throws(() => checkManifest(sample({ url: 'x' })), /unknown key "url"/)
  const proto = JSON.stringify(sample()).replace('{', '{"__proto__":{},')
  await assert.rejects(verifyHead(await seal(proto), owner.raw), /unknown key "__proto__"/)
  for (const value of [null, undefined, [], 'manifest', 1]) {
    assert.throws(() => checkManifest(value), /manifest must be an object/)
  }
})

test('numbers are positive safe integers', () => {
  const bad = [0, -1, 1.5, '1', null, true, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, [1], {}]
  for (const value of bad) {
    for (const name of ['sequence', 'expires', 'abi', 'protocol', 'save']) {
      assert.throws(() => checkManifest(sample({ [name]: value })), new RegExp(`${name} must be a positive safe`))
    }
    assert.throws(() => checkManifest(sample({ shell: { min: value, max: 2 } })), /shell min must be/)
    assert.throws(() => checkManifest(sample({ shell: { min: 1, max: value } })), /shell max must be/)
  }
  checkManifest(sample({ expires: Number.MAX_SAFE_INTEGER }))
})

test('every other manifest field is constrained', () => {
  const files = changes => sample({ files: { ...sample().files, ...changes } })
  const cases = [
    [without('format'), /format must be 1/],
    [{ format: 2, layout: 'new' }, /format must be 1/],
    [sample({ format: '1' }), /format must be 1/],
    [sample({ title: '' }), /title must be/],
    [sample({ title: ['wispwake'] }), /title must be/],
    [sample({ title: 'Wispwake' }), /title must be/],
    [sample({ title: 'wispwake\n' }), /title must be/],
    [sample({ channel: '../internal' }), /channel must be/],
    [sample({ channel: 'a'.repeat(33) }), /channel must be/],
    [sample({ action: 'install' }), /action must be/],
    [sample({ action: ['update'] }), /action must be/],
    [sample({ shell: 1 }), /shell must be an object/],
    [sample({ shell: { min: 1 } }), /shell is missing max/],
    [sample({ shell: { min: 1, max: 2, only: 1 } }), /shell has unknown key "only"/],
    [sample({ shell: { min: 3, max: 2 } }), /shell min is above max/],
    [sample({ capabilities: 'wasm' }), /capabilities must be a list/],
    [sample({ capabilities: ['wasm', 'material'] }), /sorted and unique/],
    [sample({ capabilities: ['wasm', 'wasm'] }), /sorted and unique/],
    [sample({ capabilities: ['Wasm'] }), /lower-case names/],
    [sample({ capabilities: [1] }), /lower-case names/],
    [sample({ capabilities: Array(3) }), /lower-case names/],
    [sample({ capabilities: Array.from({ length: 33 }, (_, i) => `c${10 + i}`) }), /at most 32/],
    [sample({ files: [] }), /files must be an object/],
    [sample({ files: { game: file('a', 1) } }), /files is missing lake/],
    [files({ shader: file('a', 1) }), /files has unknown key "shader"/],
    [files({ game: null }), /game descriptor must be an object/],
    [files({ game: { size: 1 } }), /game descriptor is missing sha256/],
    [files({ game: { ...file('a', 1), url: 'x' } }), /game descriptor has unknown key "url"/],
    [files({ lake: file('B', 1) }), /lake sha256 must be/],
    [files({ lake: { sha256: 'b'.repeat(63), size: 1 } }), /lake sha256 must be/],
    [files({ lake: { sha256: ['b'.repeat(64)], size: 1 } }), /lake sha256 must be/],
    [files({ atlas: file('c', '1') }), /atlas size must be/],
    [files({ atlas: file('c', 0) }), /atlas size must be/],
    [files({ atlas: file('c', 1.5) }), /atlas size must be/],
  ]
  for (const [manifest, message] of cases) assert.throws(() => checkManifest(manifest), message)
})

test('each role has its own size limit', () => {
  const limits = { game: 8 * MiB, lake: 16 * MiB, atlas: 4 * MiB, material: 4096 }
  assert.deepEqual(Object.keys(limits), ROLES)
  for (const [role, limit] of Object.entries(limits)) {
    const sized = size => sample({ files: { ...sample().files, [role]: file('a', size) } })
    checkManifest(sized(limit))
    assert.throws(() => checkManifest(sized(limit + 1)), new RegExp(`${role} size must be from 1 to ${limit}`))
  }
})

test('both compatible shells accept the update', () => {
  checkTarget(sample(), PROFILE)
  checkTarget(sample({ action: 'withdraw' }), { ...PROFILE, shell: 2 })
  checkTarget(sample(), { ...PROFILE, capabilities: ['lights', ...PROFILE.capabilities] })
})

test('each incompatibility is named', () => {
  const cases = [
    [{ title: 'fractara' }, /for title fractara, this shell has wispwake/],
    [{ channel: 'beta' }, /for channel beta, this shell has internal/],
    [{ abi: 3 }, /for abi 3, this shell has 2/],
    [{ protocol: 2 }, /for protocol 2, this shell has 1/],
    [{ save: 2 }, /for save 2, this shell has 1/],
    [{ shell: { min: 2, max: 3 } }, /needs shell 2 to 3, this is shell 1/],
    [{ capabilities: ['lights', ...PROFILE.capabilities] }, /needs lights, which this shell does not have/],
  ]
  for (const [changes, message] of cases) assert.throws(() => checkTarget(sample(changes), PROFILE), message)
  assert.throws(() => checkTarget(sample(), { ...PROFILE, shell: 3 }), /needs shell 1 to 2, this is shell 3/)
  assert.throws(() => checkTarget(sample(), { ...PROFILE, shell: '1' }), /needs shell/)
  assert.throws(() => checkTarget(sample({ sequence: 0 }), PROFILE), /sequence must be/)
})

test('base capabilities are required on both sides', () => {
  for (const name of PROFILE.capabilities) {
    const capabilities = PROFILE.capabilities.filter(other => other !== name)
    const forgot = checkManifest(sample({ capabilities }))
    const limited = { ...PROFILE, capabilities }
    assert.throws(() => checkTarget(sample(), limited), new RegExp(`needs ${name}, which this shell`))
    assert.throws(() => checkTarget(forgot, limited), new RegExp(`needs ${name}, which this shell`))
    assert.throws(() => checkTarget(forgot, PROFILE), new RegExp(`does not declare ${name}`))
  }
})

test('Wispwake\'s own files pass and come back untouched', async () => {
  const assets = new URL('../examples/wispwake/assets/', import.meta.url)
  for (const [role, name] of [['lake', 'lake.png'], ['atlas', 'atlas.png'], ['material', 'material.json']]) {
    const bytes = new Uint8Array(readFileSync(new URL(name, assets)))
    assert.equal(await verify(role, bytes), bytes)
  }
  assert.equal(await verify('game', WASM), WASM)
})

test('a file must match its descriptor', async () => {
  const good = describe(WASM)
  const flipped = WASM.slice()
  flipped[7] ^= 1
  await assert.rejects(verifyFile('game', good, flipped), /game does not match its hash/)
  await assert.rejects(verifyFile('game', good, WASM.subarray(1)), /game is 7 bytes, expected 8/)
  await assert.rejects(verifyFile('game', good, new Uint8Array(9)), /game is 9 bytes, expected 8/)
  await assert.rejects(verifyFile('game', good, WASM.buffer), /game must be a Uint8Array/)
  await assert.rejects(verifyFile('game', { ...good, size: '8' }, WASM), /game size must be/)
  await assert.rejects(verifyFile('game', undefined, WASM), /descriptor must be an object/)
  for (const role of ['shader', 'toString', undefined]) {
    await assert.rejects(verifyFile(role, good, WASM), /unknown file role/)
  }
})

test('a file with the right hash must still suit its role', async () => {
  const cut = png(1024, 512)
  cut[44] = 0
  const cases = [
    ['game', png(1, 1), /game is not a WebAssembly 1 module/],
    ['game', WASM.subarray(0, 7), /game is not a WebAssembly 1 module/],
    ['game', Uint8Array.of(0, 0x61, 0x73, 0x6d, 2, 0, 0, 0), /game is not a WebAssembly 1 module/],
    ['lake', WASM, /lake is not a complete PNG/],
    ['atlas', cut, /atlas is not a complete PNG/],
    ['lake', png(0, 1), /lake is 0x1, expected 1x1 to 4096x4096/],
    ['lake', png(1, 0), /lake is 1x0/],
    ['lake', png(4097, 1), /lake is 4097x1/],
    ['lake', png(1, 0xffffffff), /lake is 1x4294967295/],
    ['atlas', png(512, 1024), /atlas is 512x1024, expected 1024x512/],
    ['material', utf8('{}'), /material is missing water/],
  ]
  for (const [role, bytes, message] of cases) await assert.rejects(verify(role, bytes), message)
  await verify('lake', png(1, 1))
  await verify('lake', png(4096, 4096))
  await verify('atlas', png(1024, 512))

  const padded = new Uint8Array(60)
  padded.set(png(1024, 512), 7)
  await verify('atlas', padded.subarray(7, 52))
})

test('material values stay in the renderer\'s ranges', () => {
  const parse = value => parseMaterial(utf8(typeof value === 'string' ? value : JSON.stringify(value)))
  const good = { water: 1, glow: 1, exposure: 1, hue: 0 }
  assert.deepEqual(parse(good), good)
  assert.deepEqual(Object.keys(parse({ hue: 0, exposure: 1, glow: 1, water: 1 })), Object.keys(good))

  const ranges = { water: [0, 4], glow: [0, 4], exposure: [0.2, 2], hue: [-3.142, 3.142] }
  for (const [name, [low, high]] of Object.entries(ranges)) {
    const message = new RegExp(`material ${name} must be a number from ${low} to ${high}`)
    for (const value of [low, high]) assert.equal(parse({ ...good, [name]: value })[name], value)
    for (const value of [low - 0.001, high + 0.001, '1', null, [1], true]) {
      assert.throws(() => parse({ ...good, [name]: value }), message)
    }
    assert.throws(() => parse(JSON.stringify(good).replace(`"${name}":${good[name]}`, `"${name}":1e999`)), message)
    const { [name]: _, ...rest } = good
    assert.throws(() => parse(rest), new RegExp(`material is missing ${name}`))
  }
  assert.throws(() => parse({ ...good, bloom: 1 }), /unknown key "bloom"/)
  assert.throws(() => parse('[1,1,1,0]'), /material must be an object/)
  assert.throws(() => parse('null'), /material must be an object/)
  assert.throws(() => parse('{'), /material is not valid JSON/)
  assert.throws(() => parseMaterial(Uint8Array.of(0xff)), /material is not valid UTF-8/)
  assert.throws(() => parseMaterial(new Uint8Array(0)), /material is 0 bytes/)
  parse(JSON.stringify(good).padEnd(4096))
  assert.throws(() => parse(JSON.stringify(good).padEnd(4097)), /material is 4097 bytes, expected 1 to 4096/)
})
