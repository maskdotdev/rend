// node --test tests/ota-cook.mjs
// The real launcher and game sources run against a stub compiler, which returns the
// rules it was given. Set REND_REAL_BUILD=1 to also build and play every example.
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGame } from '../platform/web/game.mjs'
import { cook } from '../tools/ota/cook.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const home = 'examples/wispwake/'
const rules = home + 'src/rules.blood'
const shader = 'engine/shaders/stage.frag'
const names = ['source', 'aurora', 'bonus', 'broken', 'lights']

const compiler = `#!/bin/sh
set -eu
home=$(dirname "$0")
case $1 in
  --version) echo 'blood 0.0.19 (stub)'; exit ;;
  pkg) exit ;;
esac
echo "$PWD" >>"$home/builds"
if [ -f "$home/hook" ]; then . "$home/hook"; fi
for output; do :; done
{ printf '\\0asm\\1\\0\\0\\0'; cat ${home}src/rules.blood ${home}src/frame.blood; } >"$output"
`

function png(width, height, tag) {
  const data = Buffer.alloc(49)
  data.write('89504e470d0a1a0a0000000d49484452', 'hex')
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  data[24] = tag
  data.write('0000000049454e44ae426082', 37, 'hex')
  return data
}

async function project(t) {
  const base = await mkdtemp(join(tmpdir(), 'rend cook '))
  const root = join(base, 'my checkout'), cache = join(base, 'cache')
  const before = process.env.BLOOD
  t.after(() => {
    if (before === undefined) delete process.env.BLOOD
    else process.env.BLOOD = before
    return rm(base, { recursive: true, force: true })
  })
  for (const path of ['rend', 'workspace.blood', 'package.lock', 'engine', home + 'package.blood', home + 'src',
    home + 'assets/material.json', home + 'updates/aurora.json']) {
    await cp(join(repo, path), join(root, path), { recursive: true })
  }
  await writeFile(join(root, home, 'assets/lake.png'), png(1672, 941, 1))
  await writeFile(join(root, home, 'assets/atlas.png'), png(1024, 512, 2))
  await writeFile(join(root, home, 'updates/aurora.png'), png(1672, 941, 3))
  process.env.BLOOD = join(base, 'blood')
  await writeFile(process.env.BLOOD, compiler, { mode: 0o755 })
  return {
    root, cache,
    cook: example => cook(root, cache, example),
    read: path => readFile(join(root, path)),
    put: (path, data) => writeFile(join(root, path), data),
    hook: script => writeFile(join(base, 'hook'), script),
    // Returns the compiler's working directories since the last call.
    builds: async () => {
      const log = await readFile(join(base, 'builds'), 'utf8').catch(() => '')
      await rm(join(base, 'builds'), { force: true })
      return log.split('\n').filter(Boolean)
    },
  }
}

// Every path outside .rend, with a stamp that changes on any write.
async function stamps(root) {
  const paths = (await readdir(root, { recursive: true })).filter(path => !path.startsWith('.rend')).sort()
  return Promise.all(paths.map(async path => [path, (await stat(join(root, path), { bigint: true })).ctimeNs]))
}

const text = bytes => Buffer.from(bytes).toString('latin1')
const same = (bytes, file) => assert.ok(Buffer.from(bytes).equals(file))

test('cooks every example without touching the checkout', async t => {
  const p = await project(t)
  const before = await stamps(p.root)
  const [source, aurora, bonus, broken, lights] = await Promise.all(names.map(p.cook))
  assert.deepEqual(await stamps(p.root), before)
  assert.deepEqual(await readdir(join(p.root, '.rend')), ['build.lock'], 'the launcher keeps only its lock')
  assert.deepEqual(await readdir(p.cache), ['objects'], 'no view is left behind')

  for (const { files, shaders } of [source, aurora, bonus, broken, lights]) {
    assert.deepEqual(Object.keys(files), ['game', 'lake', 'atlas', 'material'])
    for (const bytes of [...Object.values(files), ...Object.values(shaders)]) assert.equal(bytes.constructor, Uint8Array)
    same(files.atlas, await p.read(home + 'assets/atlas.png'))
    same(shaders.vert, await p.read('engine/shaders/stage.vert'))
    same(shaders.frag, await p.read(shader))
  }
  same(source.files.lake, await p.read(home + 'assets/lake.png'))
  same(source.files.material, await p.read(home + 'assets/material.json'))
  for (const { files } of [aurora, bonus, broken, lights]) {
    same(files.lake, await p.read(home + 'updates/aurora.png'))
    assert.deepEqual(JSON.parse(text(files.material)), { water: 1.05, glow: 1.3, exposure: 1, hue: 0 })
  }

  const original = text(source.files.game)
  const richer = original.replace('points_per_hit() -> u32 { 100 }', 'points_per_hit() -> u32 { 250 }')
  assert.notEqual(richer, original)
  assert.equal(text(aurora.files.game), original)
  assert.equal(text(bonus.files.game), richer)
  assert.equal(text(broken.files.game), richer.replace('if words[0] != SCHEMA { fail', 'if used { fail'))
  assert.notEqual(text(broken.files.game), richer)
  assert.deepEqual(lights.files, bonus.files)
  for (const { capabilities } of [source, aurora, bonus, broken]) {
    assert.deepEqual(capabilities, ['material', 'sprites', 'wasm'])
  }
  assert.deepEqual(lights.capabilities, ['lights', 'material', 'sprites', 'wasm'])

  const builds = await p.builds()
  assert.equal(builds.length, 3, 'one build for each distinct game')
  for (const cwd of builds) assert.ok(cwd.endsWith('/cache/objects/.wasm'), cwd)
  assert.deepEqual(await p.cook(), source)
  assert.deepEqual(await p.cook('lights'), lights)
  assert.deepEqual(await p.builds(), [], 'a later cook reuses compiled games')
})

test('starts again after a save, then gives up', async t => {
  const p = await project(t)
  // A linked file, a copied one, and a copied one saved halfway.
  for (const [file, end] of [[shader, ''], [rules, ''], [rules, '; exit 1']]) {
    await rm(p.cache, { recursive: true, force: true })
    await p.hook(`rm "$home/hook"; printf '\\n// saved' >>"$home/my checkout/${file}"${end}`)
    const { files, shaders } = await p.cook('bonus')
    assert.equal((await p.builds()).length, 2, file)
    const current = text(await p.read(file)).replace('{ 100 }', '{ 250 }')
    assert.ok(file === shader ? text(shaders.frag) === current : text(files.game).includes(current))
  }
  await p.hook(`echo '// again' >>"$home/my checkout/${rules}"`)
  await assert.rejects(p.cook(), { code: 'STALE_BUILD', message: 'Could not cook source: Sources changed during the build' })
  assert.equal((await p.builds()).length, 3)
  assert.deepEqual(await readdir(p.cache), ['objects'])
})

test('names what is wrong, and a failure does not block the next cook', async t => {
  const p = await project(t)
  await assert.rejects(p.cook('constructor'), /^Error: Unknown example "constructor"\. Expected source, aurora, bonus, broken, lights\.$/)
  await assert.rejects(cook('checkout', p.cache), /^Error: root must be an absolute path$/)
  await assert.rejects(cook(p.root), /^Error: cache must be an absolute path$/)

  const art = home + 'updates/aurora.png'
  await p.put(art, png(0, 10, 3))
  await assert.rejects(p.cook('aurora'), /^Error: Could not cook aurora: examples\/wispwake\/updates\/aurora\.png is 0x10/)
  await rm(join(p.root, art))
  await assert.rejects(p.cook('aurora'), /^Error: Could not cook aurora: ENOENT.*updates\/aurora\.png'$/)
  await p.put(art, png(1672, 941, 3))

  const original = await p.read(rules)
  await p.put(rules, text(original).replace('{ 100 }', '{ 120 }'))
  await assert.rejects(p.cook('bonus'), /rules\.blood must contain "fn points_per_hit\(\) -> u32 \{ 100 \}" exactly once$/)
  await p.put(rules, original)
  assert.deepEqual(await p.builds(), [], 'none of these reached the compiler')

  await p.hook(`rm "$home/hook"; echo 'rules.blood:4: bad type' >&2; exit 1`)
  const [failed, next] = await Promise.allSettled([p.cook('bonus'), p.cook('bonus')])
  assert.match(failed.reason.message, /^Could not cook bonus: .*\nrules\.blood:4: bad type$/s)
  assert.equal(next.status, 'fulfilled')
  assert.equal((await p.builds()).length, 2)
  assert.deepEqual(await readdir(p.cache), ['objects'])
})

function request(state = [], [op, x, y, pointer] = [0, 0, 0, 0]) {
  const input = new Uint32Array(40)
  input.set([2, 0, op, x, y, pointer, 0xffffffff, 0])
  input.set(state, 8)
  return input
}

test('builds and plays every example with Blood', { skip: !process.env.REND_REAL_BUILD }, async t => {
  const cache = await mkdtemp(join(tmpdir(), 'rend cook real '))
  t.after(() => rm(cache, { recursive: true, force: true }))
  const cooked = {}
  for (const name of names) {
    const start = performance.now()
    cooked[name] = await cook(repo, cache, name)
    t.diagnostic(`${name}: ${Math.round(performance.now() - start)} ms`)
  }
  assert.deepEqual(cooked.aurora.files.game, cooked.source.files.game)
  assert.deepEqual(cooked.lights.files, cooked.bonus.files)
  same(cooked.aurora.files.lake, await readFile(join(repo, home, 'updates/aurora.png')))

  const [source, bonus, broken] = await Promise.all(['source', 'bonus', 'broken'].map(name => createGame(cooked[name].files.game)))
  const play = (game, ...args) => game.frame(request(...args)).slice(0, 32)
  const tap = (game, state) => play(game, play(game, state, [1, 345, 290, 7]), [2, 345, 290, 7])
  const saved = tap(source, play(source))
  assert.equal(saved[2], 100)
  assert.deepEqual(play(bonus, saved), saved, 'an update continues the saved game')
  assert.equal(tap(bonus, play(bonus))[2], 250)
  const cold = play(broken)
  assert.deepEqual(cold, play(source))
  for (const state of [cold, saved]) assert.throws(() => play(broken, state), { status: 3 })
})
