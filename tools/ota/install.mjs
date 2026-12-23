// Assembles the native and web shells that the internal update demo installs. A shell holds only
// the files listed here, a pinned public key and a signed base game. It is never changed in
// place: a new shell needs a new directory, and downloaded updates live elsewhere.
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ROLES, checkTarget, sha256, verifyFile, verifyHead } from '../../platform/updates/manifest.mjs'

import { PROFILES } from './routes.mjs'

const RUNTIME = [
  'platform/updates/session.mjs', 'platform/updates/updater.mjs', 'platform/updates/store.mjs',
  'platform/updates/manifest.mjs', 'platform/updates/fetch.mjs',
  'platform/updates/bundles.mjs', 'platform/updates/checkpoint.mjs', 'platform/updates/record.mjs',
  'platform/updates/settings.mjs',
]
// Each installed name and the repository file it comes from.
const SOURCES = {
  native: {
    ...inPlace([
      ...RUNTIME, 'platform/updates/native.mjs', 'platform/updates/files.mjs',
      'tools/preview/targets.mjs', 'tools/preview/actions.mjs',
    ]),
    'native.mjs': 'platform/shell/native.mjs',
  },
  web: {
    ...inPlace([
      ...RUNTIME, 'platform/updates/browser.mjs', 'platform/updates/indexed.mjs',
      'platform/web/game.mjs', 'platform/web/renderer.mjs', 'platform/web/host.mjs', 'platform/web/input.mjs',
    ]),
    'web.mjs': 'platform/shell/web.mjs',
    'shell.css': 'platform/shell/shell.css',
    'index.html': 'platform/shell/index.html',
    'wisp.svg': 'platform/web/wisp.svg',
  },
}
const WORKER = 'platform/shell/sw.js'
const WORKER_SLOT = 'const SHELL = null'

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const MAX_INTERVAL = 0x7fffffff // a longer timer fires at once
const IMPORT = /\b(?:from|import\s*\(?)\s*(['"])(.+?)\1/g

/**
 * Writes `dir/native` and `dir/web`, and returns both paths. `dir` appears complete or not at all.
 * `base` is { manifest, head, files }, `key` the raw public key, `shaders` { vert, frag } as bytes,
 * and `host` the executable from tools/build-ota-host.
 */
export async function assemble({ root, dir, base, key, shaders, feed, interval = 2000, host }) {
  for (const [name, path] of Object.entries({ root, dir, host })) {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`${name} must be an absolute path`)
  }
  const target = resolve(dir)
  await checkAbsent(target)
  checkFeed(feed)
  if (!Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL) {
    throw new Error(`interval must be from 1 to ${MAX_INTERVAL} ms`)
  }

  const pinned = new Uint8Array(key)
  const content = new Map([...copyShaders(shaders), ...await copyBase(base, pinned)])
  const config = {
    key: Buffer.from(pinned).toString('hex'), feed, interval, baseHash: await sha256(content.get('base/head.json')),
  }
  const sources = await readSources(root)
  const executable = await readHost(host)

  const shells = {}
  for (const [platform, names] of Object.entries(SOURCES)) {
    const files = new Map(Object.entries(names).map(([name, source]) => [name, sources.get(source)]))
    checkImports(platform, files)
    for (const [name, bytes] of content) files.set(name, bytes)
    files.set('config.json', JSON.stringify({ ...config, profile: PROFILES[platform] }, null, 2) + '\n')
    shells[platform] = files
  }
  shells.native.set('host', executable)
  shells.web.set('sw.js', await fillWorker(sources.get(WORKER), shells.web))

  await place(target, shells)
  return { native: join(target, 'native'), web: join(target, 'web') }
}

function inPlace(names) {
  return Object.fromEntries(names.map(name => [name, name]))
}

async function checkAbsent(target) {
  try {
    await lstat(target)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  throw alreadyExists(target)
}

const alreadyExists = (target, cause) =>
  new Error(`${target} already exists. An installed shell is never replaced, so choose a new directory`, { cause })

function checkFeed(feed) {
  const url = URL.canParse(feed) ? new URL(feed) : null
  if (!url || url.origin !== feed || url.protocol !== 'http:' || !LOOPBACK.includes(url.hostname)) {
    throw new Error(`feed must be a loopback HTTP origin such as http://127.0.0.1:61923, not ${JSON.stringify(feed)}`)
  }
}

function copyShaders(shaders) {
  return ['vert', 'frag'].map(kind => {
    const bytes = shaders?.[kind]
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error(`${kind} shader must be a non-empty Uint8Array`)
    return [`shaders/stage.${kind}`, new Uint8Array(bytes)]
  })
}

// Proves that both shells will accept the base they boot from. Bytes are copied before they are
// checked, so a later change by the caller cannot reach the shell.
async function copyBase({ manifest: expected, head: signed, files }, key) {
  const head = new Uint8Array(signed)
  const contents = ROLES.map(role => {
    if (!(files?.[role] instanceof Uint8Array)) throw new Error(`base ${role} must be a Uint8Array`)
    return [role, new Uint8Array(files[role])]
  })
  const unknown = Object.keys(files).find(role => !ROLES.includes(role))
  if (unknown !== undefined) throw new Error(`base has unknown file ${JSON.stringify(unknown)}`)

  const manifest = await verifyHead(head, key)
  if (!isDeepStrictEqual(manifest, expected)) throw new Error('base manifest is not the one its head signs')
  for (const profile of Object.values(PROFILES)) checkTarget(manifest, profile)
  const copied = [['base/head.json', head]]
  for (const [role, bytes] of contents) {
    const descriptor = manifest.files[role]
    copied.push([`base/objects/${descriptor.sha256}`, await verifyFile(role, descriptor, bytes)])
  }
  return copied
}

// Reads each file once, so both shells get the same runtime. Links are refused because they could
// bring in files from outside the list.
async function readSources(root) {
  const top = await realpath(root)
  const names = new Set([...Object.values(SOURCES).flatMap(Object.values), WORKER])
  const sources = new Map()
  const missing = []
  for (const name of names) {
    const path = join(top, name)
    try {
      if (await realpath(path) !== path) throw new Error(`${path} must not be a link`)
      sources.set(name, await readFile(path))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      missing.push(name)
    }
  }
  if (missing.length) throw new Error(`${top} is missing ${missing.join(', ')}`)
  return sources
}

async function readHost(path) {
  const info = await stat(path).catch(cause => {
    throw new Error(`no native host at ${path}. Build it with ./tools/build-ota-host`, { cause })
  })
  if (!info.isFile() || !(info.mode & 0o111)) throw new Error(`native host ${path} is not an executable file`)
  return readFile(path)
}

// A module that is missing from the lists above fails here instead of at the first launch.
function checkImports(platform, files) {
  for (const [name, bytes] of files) {
    if (!name.endsWith('.mjs')) continue
    for (const [, , specifier] of bytes.toString().matchAll(IMPORT)) {
      if (platform === 'native' && specifier.startsWith('node:')) continue
      const { pathname } = new URL(specifier, `file:///${name}`)
      if (!files.has(pathname.slice(1))) {
        throw new Error(`${name} imports ${specifier}, which is not in the ${platform} shell`)
      }
    }
  }
}

// The worker cannot list itself. The page is listed as /, the address that browsers open.
async function fillWorker(template, files) {
  const parts = template.toString().split(WORKER_SLOT)
  if (parts.length !== 2) throw new Error(`${WORKER} must contain "${WORKER_SLOT}" exactly once`)
  const hashes = {}
  for (const [name, content] of files) {
    hashes[name === 'index.html' ? '/' : `/${name}`] = await sha256(Buffer.from(content))
  }
  const id = await sha256(Buffer.from(JSON.stringify(hashes)))
  return parts.join(`const SHELL = ${JSON.stringify({ id, files: hashes }, null, 2)}`)
}

// Both shells are written beside the target and appear in one rename.
async function place(target, shells) {
  await mkdir(dirname(target), { recursive: true })
  const stage = await mkdtemp(join(dirname(target), '.shells-'))
  try {
    for (const [platform, files] of Object.entries(shells)) {
      for (const [name, content] of files) {
        const path = join(stage, platform, name)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, content, { flag: 'wx', mode: name === 'host' ? 0o555 : 0o444, flush: true })
      }
    }
    await rename(stage, target)
  } catch (error) {
    await rm(stage, { recursive: true, force: true })
    if (['EEXIST', 'ENOTEMPTY', 'ENOTDIR'].includes(error.code)) throw alreadyExists(target, error)
    throw error
  }
}
