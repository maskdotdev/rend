// Cooks the packages for the local update demo. Each example is the real game with a
// few named edits, built from a private view of the checkout that is mostly links.
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createBuilder } from '../preview/build.mjs'
import { gameProfile } from '../preview/game-profile.mjs'
import { withoutNames } from './wasm.mjs'

const TRIES = 3
const game = gameProfile('wispwake')
const src = 'examples/wispwake/src'

const AURORA = {
  [game.lake]: 'examples/wispwake/updates/aurora.png',
  [game.material]: 'examples/wispwake/updates/aurora.json',
}
const BONUS = {
  file: `${src}/rules.blood`,
  from: 'fn points_per_hit() -> u32 { 100 }',
  to: 'fn points_per_hit() -> u32 { 250 }',
}
// A new game still starts from 32 zeros. Every saved one is refused.
const BROKEN = {
  file: `${src}/frame.blood`,
  from: 'if words[0] != SCHEMA { fail .Incompatible }',
  to: 'if used { fail .Incompatible }',
}
const EXAMPLES = {
  source: {},
  aurora: { art: AURORA },
  bonus: { art: AURORA, edits: [BONUS] },
  broken: { art: AURORA, edits: [BONUS, BROKEN] },
  lights: { art: AURORA, edits: [BONUS], needs: ['lights'] },
}

// The compiler workspace in a cache has one writer, so cooks in this process take turns.
let last = Promise.resolve()

/**
 * Builds one example. `root` is the checkout and is only read. `cache` is a private
 * directory that keeps compiled objects between calls. Give each process its own.
 * Returns the bytes of each file and the sorted capabilities the package needs. The game
 * loses its debug names, which change with every build.
 */
export async function cook(root, cache, example = 'source') {
  if (!Object.hasOwn(EXAMPLES, example)) {
    throw new Error(`Unknown example ${JSON.stringify(example)}. Expected ${Object.keys(EXAMPLES).join(', ')}.`)
  }
  for (const [name, path] of Object.entries({ root, cache })) {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`${name} must be an absolute path`)
  }
  const job = last.then(() => cookStable(root, cache, example))
  last = job.catch(() => {})
  return job
}

// A save during the build starts it again from the new sources.
async function cookStable(root, cache, example) {
  const { art = {}, edits = [], needs = [] } = EXAMPLES[example]
  for (let tries = 1; ; tries++) {
    try {
      const output = await build(root, cache, art, edits)
      return { ...output, capabilities: ['material', 'sprites', 'wasm', ...needs].sort() }
    } catch (cause) {
      if (cause.code === 'STALE_BUILD' && tries < TRIES) continue
      // Name the file that was read, not the place it takes in the view.
      let { message } = cause
      for (const [path, from] of Object.entries(art)) message = message.replaceAll(path, from)
      throw Object.assign(new Error(`Could not cook ${example}: ${message}`, { cause }), { code: cause.code })
    }
  }
}

async function build(root, cache, art, edits) {
  const objects = join(cache, 'objects')
  const before = await readCopied(root, art)
  await mkdir(cache, { recursive: true, mode: 0o700 })
  const view = await mkdtemp(join(cache, 'view-'))
  try {
    await compose(root, view, art, edit(before, edits))
    let names, failure
    try {
      names = await createBuilder({ root: view, dir: objects, native: false, interpreter: true })()
    } catch (error) {
      failure = error
    }
    // The builder follows links, so it notices edits to linked files. Check the copies here.
    const after = await readCopied(root, art).catch(() => null)
    if (!isDeepStrictEqual(before, after)) {
      throw Object.assign(new Error('Sources changed during the build', { cause: failure }), { code: 'STALE_BUILD' })
    }
    if (failure) throw failure

    const object = async name => new Uint8Array(await readFile(join(objects, name)))
    const [wasm, lake, atlas, vert, frag] = await Promise.all([
      `${names.game}.wasm`, `${names.lake}.png`, `${names.atlas}.png`, `${names.vert}.vert`, `${names.frag}.frag`,
    ].map(object))
    return {
      files: { game: withoutNames(wasm), lake, atlas, material: new Uint8Array(before.get(game.material)) },
      shaders: { vert, frag },
    }
  } finally {
    await rm(view, { recursive: true, force: true })
  }
}

// The game's sources and material, by their path in the view. All of them are small.
async function readCopied(root, art) {
  const names = (await readdir(join(root, src), { recursive: true })).sort()
  const paths = names
    .filter(name => name.endsWith('.blood') && !basename(name).startsWith('.'))
    .map(name => join(src, name))
  return new Map(await Promise.all([...paths, game.material].map(async path =>
    [path, await readFile(join(root, art[path] ?? path))])))
}

function edit(copied, edits) {
  const edited = new Map(copied)
  for (const { file, from, to } of edits) {
    const parts = edited.get(file)?.toString('utf8').split(from) ?? []
    if (parts.length !== 2) throw new Error(`${file} must contain ${JSON.stringify(from)} exactly once`)
    edited.set(file, Buffer.from(parts.join(to)))
  }
  return edited
}

async function compose(root, view, art, copied) {
  const linked = ['rend', 'engine', ...game.packages.filter(path => !path.startsWith('engine/')), game.lake, game.atlas]
  for (const path of [...linked, ...copied.keys()]) await mkdir(dirname(join(view, path)), { recursive: true })
  await Promise.all([
    // A fresh checkout has no .rend until its launcher runs.
    symlink(join(root, '.rend'), join(view, '.rend')),
    ...linked.map(async path => {
      const from = join(root, art[path] ?? path)
      await stat(from)
      await symlink(from, join(view, path))
    }),
    ...[...copied].map(([path, data]) => writeFile(join(view, path), data)),
  ])
}
