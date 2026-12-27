// Checks that pixel games update and roll back without risking the installed game or its save.
// Keys, signatures, files, locks and processes are real. Where a test needs no real client, a stand-in
// reads the installed file to decide how to behave. The last tests run signed apps and real browsers.
// Usage: node --test --test-timeout=120000 tests/pixels/updates.mjs (Node 22.16 or later)
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { verifyHead } from '../../platform/updates/manifest.mjs'
import {
  contractOf, create, feedSource, openApp, openBrowser, openInstallation, openPage, play, readKey, sign, trial, trialApp,
  withdraw,
} from '../../tools/pixels/updates.mjs'

const MODULE = new URL('../../tools/pixels/updates.mjs', import.meta.url)
const PROBE = {
  name: 'probe', renderer: 'pixels', id: 'org.rend.probe', title: 'Probe', width: 64, height: 36, words: 16,
  keys: 3, bindings: { Space: 1, KeyX: 2 }, controls: { primary: 1 }, save: { mac: 'probe.v1', web: 'org.rend.probe' },
}
// A second title with another shape and none of the optional features.
const DRIFT = {
  name: 'drift', renderer: 'pixels', id: 'org.rend.drift', title: 'Drift', width: 48, height: 80, words: 4,
  keys: 1, bindings: { Enter: 1 },
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

/// A complete offline page. `code` runs after the first frame.
const page = (project, color, code = '') => `<!doctype html><canvas width=${project.width} height=${project.height}></canvas>
<script>
const canvas = document.querySelector('canvas'), context = canvas.getContext('2d')
const image = context.createImageData(canvas.width, canvas.height)
new Uint32Array(image.data.buffer).forEach((_, i, words) => { words[i] = 0xff000000 | ${color} + i })
function frame() { context.putImageData(image, 0, 0); requestAnimationFrame(frame) }
frame()
${code}
</script>`

function lab(t, project = PROBE) {
  const runs = fileURLToPath(new URL('../../.rend/qa/runs/', import.meta.url))
  mkdirSync(runs, { recursive: true })
  const dir = realpathSync(mkdtempSync(join(runs, 'signed-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const publisher = join(dir, 'publisher'), installed = join(dir, 'installed')
  let now = Date.now()
  const self = {
    dir, publisher, installed, project, source: feedSource(publisher),
    create: () => create(publisher),
    async release(text, options, change = {}) {
      const file = join(mkdtempSync(join(dir, 'build-')), 'Probe.html')
      writeFileSync(file, text)
      return sign(publisher, { ...project, ...change }, { web: file }, options)
    },
    async open(options = {}) {
      const installation = await openInstallation({
        dir: installed, key: await readKey(publisher), name: project.name, target: 'web',
        contract: contractOf(project), now: () => now, ...options,
      })
      t.after(installation.close)
      return installation
    },
    pass: ms => { now += ms },
    folders: () => readdirSync(join(installed, 'releases')).sort(),
  }
  return self
}

/// A client that presents its own file, unless the file says otherwise.
function stand(seen = []) {
  return async release => {
    const text = readFileSync(release.path, 'utf8')
    seen.push({ text, save: release.save, sequence: release.sequence })
    if (text.includes('crash')) throw new Error('the client crashed')
    return { path: release.path, presented: hash(text), save: release.save }
  }
}

async function ready(t, texts = ['one']) {
  const at = lab(t)
  await at.create()
  const installation = await at.open()
  const launch = stand()
  for (const text of texts) {
    await at.release(text)
    await installation.activate({ source: at.source, launch })
  }
  return { ...at, installation, launch }
}

/// A feed whose head or objects differ from the real one.
const bend = (source, change) => ({ head: () => source.head(), object: (name, size) => source.object(name, size), ...change })

// Signing

test('keys are private and never replaced', async t => {
  const at = lab(t)
  const key = await at.create()
  assert.equal(key.length, 32)
  assert.deepEqual(await readKey(at.publisher), key)
  assert.equal(statSync(at.publisher).mode & 0o777, 0o700)
  assert.equal(statSync(join(at.publisher, 'private.pem')).mode & 0o777, 0o600)
  await assert.rejects(at.create(), /never replaced/)
  assert.deepEqual(await readKey(at.publisher), key)
})

test('an installation holds the whole signed page and no signing material', async t => {
  const { installation, installed, source, launch, release, folders } = await ready(t, [])
  await assert.rejects(installation.start(launch), /not installed yet/)
  const one = await release('one')
  const result = await installation.activate({ source, launch })
  assert.deepEqual([result.outcome, result.sequence, result.presented], ['installed', 1, hash('one')])
  assert.equal(result.path, join(installed, 'releases', one.revision, 'Probe.html'))
  assert.equal(statSync(result.path).mode & 0o777, 0o444)
  assert.deepEqual(folders(), [one.revision])
  assert.ok(!readdirSync(installed, { recursive: true }).some(name => /pem|key/.test(name)))
  assert.equal((await installation.activate({ source, launch: assert.fail })).outcome, 'current')
})

test('missing, changed and foreign signatures are refused before anything is stored', async t => {
  const { installation, installed, source, launch, release } = await ready(t)
  const before = readFileSync(join(installed, 'state.json'), 'utf8')
  await release('two')
  const head = JSON.parse(new TextDecoder().decode(await source.head()))
  const offer = value => installation.activate({
    source: bend(source, { head: async () => new Uint8Array(Buffer.from(JSON.stringify(value))) }), launch: assert.fail,
  })
  await assert.rejects(offer({ payload: head.payload }), /must have a payload and a signature/)
  await assert.rejects(offer({ ...head, signature: '' }), /64 bytes/)
  await assert.rejects(offer({ ...head, signature: Buffer.alloc(64).toString('base64url') }), /does not match/)
  const payload = JSON.parse(Buffer.from(head.payload, 'base64url'))
  const forged = Buffer.from(JSON.stringify({ ...payload, sequence: 9 })).toString('base64url')
  await assert.rejects(offer({ ...head, payload: forged }), /does not match/)

  const stranger = lab(t)
  await stranger.create()
  await stranger.release('evil')
  await assert.rejects(installation.activate({ source: stranger.source, launch: assert.fail }), /does not match/)
  assert.equal(readFileSync(join(installed, 'state.json'), 'utf8'), before)
  assert.equal((await installation.activate({ source, launch })).outcome, 'updated')
})

test('packet and pixel installers refuse each other\'s releases', async t => {
  const at = lab(t)
  const key = await at.create()
  await at.release('one')
  await assert.rejects(verifyHead(await at.source.head(), key), /manifest format must be 1/)
})

test('a replaced publisher key cannot take over an installation', async t => {
  const at = await ready(t)
  await at.installation.close()
  const { publicKey } = generateKeyPairSync('ed25519')
  const key = new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
  await assert.rejects(at.open({ key }), /cannot trust the installed game's record/)
  await (await at.open()).close()
})

test('links and mislabelled builds are never signed', async t => {
  const at = lab(t)
  await at.create()
  const file = join(at.dir, 'Probe.html'), link = join(at.dir, 'Link.html'), text = join(at.dir, 'Probe.txt')
  for (const path of [file, text]) writeFileSync(path, 'one')
  symlinkSync(file, link)
  await assert.rejects(sign(at.publisher, PROBE, { web: link }), /not a regular file/)
  await assert.rejects(sign(at.publisher, PROBE, { web: text }), /must be one HTML file/)
  await assert.rejects(sign(at.publisher, PROBE, {}), /targets must be among/)
  assert.deepEqual(contractOf({ ...PROBE, renderer: 'sprites' }), contractOf(PROBE))
  await assert.rejects(at.source.head(), { code: 'ENOENT' })
})

// Compatibility and order

test('a release that changes the contract is refused by name', async t => {
  const { installation, source, release } = await ready(t)
  const changes = {
    id: 'org.rend.other', title: 'Other', width: 65, height: 37, keys: 7, bindings: { Space: 2, KeyX: 1 },
    controls: { primary: 2 }, save: { mac: 'probe.v1', web: 'elsewhere' }, audio: { count: 1, table: 0, rate: 22050 },
  }
  for (const [name, value] of Object.entries(changes)) {
    await release('two', {}, { [name]: value })
    const field = name === 'audio' ? 'capabilities' : name
    await assert.rejects(installation.activate({ source, launch: assert.fail }), new RegExp(`changes ${field}, which needs`))
  }
  assert.deepEqual([installation.status().sequence, installation.status().highWater], [1, 1])
})

test('field order and words outside the contract do not matter', async t => {
  const { installation, source, release, launch } = await ready(t)
  await release('two', {}, { bindings: { KeyX: 2, Space: 1 }, words: 32, description: 'New' })
  assert.equal((await installation.activate({ source, launch })).outcome, 'updated')
})

test('another title or a missing target is refused', async t => {
  const at = await ready(t)
  await at.installation.close()
  await assert.rejects(at.open({ name: 'drift' }), /cannot trust/)
  const options = { dir: join(at.dir, 'other'), launch: assert.fail }
  const drift = await at.open({ ...options, name: 'drift' })
  await assert.rejects(drift.activate({ source: at.source, launch: assert.fail }), /for probe, this is drift/)
  const mac = await at.open({ ...options, dir: join(at.dir, 'mac'), target: 'macos' })
  await assert.rejects(mac.activate({ source: at.source, launch: assert.fail }), /no macos build/)
})

test('downgrades, reused sequences and expired releases are denied', async t => {
  const at = await ready(t)
  const old = await at.source.head()
  cpSync(at.publisher, join(at.dir, 'fork'), { recursive: true })
  await at.release('two')
  await at.installation.activate({ source: at.source, launch: at.launch })
  const denied = (source, reason) => assert.rejects(at.installation.activate({ source, launch: assert.fail }), reason)
  await denied(bend(at.source, { head: async () => old }), /update 1 is older than 2/)

  const file = join(at.dir, 'Probe.html')
  writeFileSync(file, 'another two')
  await sign(join(at.dir, 'fork'), PROBE, { web: file })
  await denied(feedSource(join(at.dir, 'fork')), /seen a different update 2/)

  await at.release('three', { expires: Date.now() + 60_000 })
  const slow = bend(at.source, { object: async (...args) => { at.pass(120_000); return at.source.object(...args) } })
  await denied(slow, /update 3 has expired/) // while it was downloading
  await denied(at.source, /update 3 has expired/)
  await denied(bend(at.source, { head: async () => old }), /older than 3/)
  assert.equal(at.installation.status().sequence, 2)
})

// Failure and recovery

test('every kind of bad receipt keeps the old game and its save', async t => {
  const { installation, source, release, launch, folders } = await ready(t)
  await installation.save(219)
  const good = async (release, change) => ({ ...await stand()(release), ...change })
  const failures = [
    [async () => { throw new Error('no window') }, /no window/],
    [async () => undefined, /not from the installed client/],
    [release => good(release, { path: '/tmp/fresh-build.html' }), /not from the installed client/],
    [release => good(release, { presented: undefined }), /did not confirm a presented frame/],
    [release => good(release, { presented: 'yes' }), /did not confirm a presented frame/],
    [release => good(release, { save: 0 }), /changed the save/],
    [async release => { chmodSync(release.path, 0o644); writeFileSync(release.path, 'patched'); return good(release) }, /damaged on disk/],
  ]
  for (const [i, [bad, reason]] of failures.entries()) {
    await release('bad ' + i)
    const result = await installation.activate({ source, launch: bad })
    assert.deepEqual([result.outcome, result.sequence, result.save], ['rolled-back', 1, 219])
    assert.match(result.reason, reason)
    assert.equal((await installation.activate({ source, launch: assert.fail })).outcome, 'blocked')
    assert.equal((await installation.start(launch)).presented, hash('one'))
  }
  await release('fixed')
  const fixed = await installation.activate({ source, launch })
  assert.deepEqual([fixed.outcome, fixed.sequence, fixed.save], ['updated', failures.length + 2, 219])
  assert.equal(folders().length, 2)
})

test('a failed first launch installs nothing and may be tried again', async t => {
  const { installation, source, release, launch } = await ready(t, [])
  await release('one')
  await assert.rejects(installation.activate({ source, launch: async () => { throw new Error('no window') } }), /no window/)
  assert.equal(installation.status().sequence, null)
  assert.equal((await installation.activate({ source, launch })).outcome, 'installed')
})

test('a trial without a visible screen is not held against the release', async t => {
  const { installation, source, release, launch } = await ready(t)
  const unseen = async () => { throw Object.assign(new Error('the window was never visible'), { unseen: true }) }
  await release('two')
  await assert.rejects(installation.activate({ source, launch: unseen }), /never visible/)
  await assert.rejects(installation.start(unseen), /never visible/)
  assert.deepEqual([installation.status().sequence, installation.status().highWater], [1, 2])
  assert.equal((await installation.activate({ source, launch })).outcome, 'updated')
  await assert.rejects(installation.start(unseen), /never visible/)
  assert.equal(installation.status().sequence, 2, 'a hidden screen sent the game back to an old release')
})

test('damaged downloads never run, and a good copy still installs', async t => {
  const { installation, source, release, launch } = await ready(t)
  await release('two')
  for (const [object, reason] of [
    [async () => Buffer.from('TWO'), /does not match its hash/], [async () => Buffer.from('longer'), /wrong size/],
    [async () => null, /missing/], [async () => { throw new Error('feed lost') }, /feed lost/],
  ]) await assert.rejects(installation.activate({ source: bend(source, { object }), launch: assert.fail }), reason)
  assert.equal((await installation.activate({ source, launch })).outcome, 'updated')
})

test('a failed write at confirmation returns to the old game', { skip: process.getuid?.() === 0 }, async t => {
  const { installation, installed, source, release, launch } = await ready(t)
  await installation.save(7)
  await release('two')
  try {
    await assert.rejects(installation.activate({ source, async launch(release) {
      chmodSync(installed, 0o500)
      return launch(release)
    } }), /Could not save the update state/)
  } finally { chmodSync(installed, 0o700) }
  assert.deepEqual([installation.status().sequence, installation.status().save], [1, 7])
  assert.equal((await installation.start(launch)).presented, hash('one'))
  assert.equal((await installation.activate({ source, launch })).outcome, 'updated')
})

test('a supervisor killed during a trial comes back to the old game', async t => {
  const at = await ready(t)
  await at.installation.save(41)
  await at.installation.close()
  await at.release('two')
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { feedSource, openInstallation, readKey } from ${JSON.stringify(MODULE.href)}
    const [dir, publisher] = process.argv.slice(1)
    const installation = await openInstallation({ dir, key: await readKey(publisher), name: 'probe', target: 'web' })
    await installation.activate({ source: feedSource(publisher), launch: () => new Promise(() => {
      process.stdout.write('trial')
      setInterval(() => {}, 1000)
    }) })`, at.installed, at.publisher], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => child.kill('SIGKILL'))
  await once(child.stdout, 'data')
  await assert.rejects(at.open(), /already open/)
  assert.equal(JSON.parse(readFileSync(join(at.installed, 'state.json'))).highest.status, 'trial')
  child.kill('SIGKILL')
  await once(child, 'exit')

  const again = await at.open()
  assert.deepEqual([again.status().sequence, again.status().highWater, again.status().save], [1, 2, 41])
  assert.equal((await again.activate({ source: at.source, launch: assert.fail })).outcome, 'blocked')
  const started = await again.start(at.launch)
  assert.deepEqual([started.outcome, started.presented], ['started', hash('one')])
})

test('a damaged or crashing release recovers to the one before it with the latest save', async t => {
  for (const damage of [path => rmSync(path), path => { chmodSync(path, 0o644); writeFileSync(path, 'tampered') }]) {
    const at = await ready(t, ['one', 'two'])
    await at.installation.save(99)
    damage((await at.installation.start(at.launch)).path)
    const seen = []
    const result = await at.installation.start(stand(seen))
    assert.deepEqual([result.outcome, result.sequence, result.highWater, result.save], ['recovered', 1, 2, 99])
    assert.match(result.reason, /release 2 did not start/)
    assert.deepEqual(seen.map(({ text, save }) => [text, save]), [['one', 99]])
    await at.installation.close()
    assert.equal((await at.open()).status().sequence, 1)
  }
})

test('files beside the installed page do not count as damage', async t => {
  const { installation, launch } = await ready(t)
  const { path } = await installation.start(launch)
  writeFileSync(join(dirname(path), '.DS_Store'), '')
  assert.equal((await installation.start(launch)).outcome, 'started')
})

test('a signed rollback restores old files under a newer sequence and closes the way back', async t => {
  const { installation, publisher, source, launch, folders } = await ready(t, ['one', 'two'])
  await installation.save(12)
  for (const bad of [0, 2, 3, 1.5]) await assert.rejects(withdraw(publisher, 'probe', bad), /cannot roll back/)
  const build = await withdraw(publisher, 'probe', 1)
  const result = await installation.activate({ source, launch })
  assert.deepEqual([result.outcome, result.sequence, result.save, result.presented], ['withdrawn', 3, 12, hash('one')])
  rmSync(result.path)
  await assert.rejects(installation.start(launch), /release 3 did not start/) // never the withdrawn release 2
  await assert.rejects(installation.activate({ source, launch: assert.fail }).then(({ outcome }) => {
    assert.equal(outcome, 'current')
    throw new Error('current')
  }), /current/)
  assert.ok(folders().includes(build.revision))
})

test('progress saved during a trial reaches whichever game wins', async t => {
  const { installation, source, release, launch } = await ready(t)
  for (const [text, outcome, save] of [['two', 'updated', 5], ['crash', 'rolled-back', 6]]) {
    await release(text)
    let saving
    const result = await installation.activate({ source, launch(release) {
      saving = installation.save(save)
      return launch(release)
    } })
    await saving
    assert.equal(result.outcome, outcome)
    assert.deepEqual([installation.status().sequence, installation.status().save], [2, save])
  }
  for (const bad of [-1, 1.5, 2 ** 32, '5', undefined]) await assert.rejects(installation.save(bad), /unsigned word/)
})

// Mac apps

const apple = process.platform === 'darwin' && process.arch === 'arm64' ? false : 'needs a Mac with Apple silicon'

/// A real signed app without a window. It answers a trial the way platform/native/macos/pixel_trial.h does.
function app(dir, text, id = PROBE.id + '.updates') {
  const bundle = join(mkdtempSync(join(dir, 'app-')), 'Probe Game.app'), contents = join(bundle, 'Contents')
  mkdirSync(join(contents, 'MacOS'), { recursive: true })
  writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>Probe</string><key>CFBundleIdentifier</key><string>${id}</string>
    <key>CFBundlePackageType</key><string>APPL</string></dict></plist>`)
  const source = join(dirname(bundle), 'probe.c')
  writeFileSync(source, String.raw`#include <stdio.h>
    #include <stdlib.h>
    #include <string.h>
    #include <unistd.h>
    int main(int n, char **a) {
      (void)n;
      const char *text = "${text}", *file = getenv("REND_TRIAL_FILE"), *save = getenv("REND_TRIAL_SAVE");
      if (!strcmp(text, "crash")) { fputs("noise\ntrial: bad rules\nnoise\n", stderr); return 1; }
      if (!strcmp(text, "unseen")) { fputs("trial: the window was never visible\n", stderr); return 75; }
      a[0][strlen(a[0]) - strlen("/Contents/MacOS/Probe")] = 0;
      char draft[1024];
      snprintf(draft, sizeof draft, "%s.tmp", file);
      FILE *f = fopen(draft, "w");
      fprintf(f, "{\"path\":\"%s\",\"presented\":\"${hash(text)}\",\"save\":%s}", a[0], save ? save : "null");
      fclose(f);
      rename(draft, file);
      if (getenv("REND_TRIAL_KEEP")) pause();
      return 0;
    }`)
  execFileSync('xcrun', ['clang', '-arch', 'arm64', source, '-o', join(contents, 'MacOS/Probe')])
  execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', bundle], { stdio: 'pipe' })
  return bundle
}

test('macos: a signed app installs whole, runs from its folder and rolls back', { skip: apple }, async t => {
  const at = lab(t)
  await at.create()
  await assert.rejects(sign(at.publisher, PROBE, { macos: app(at.dir, 'one', 'org.rend.other') }), /signed as org.rend.other/)
  await assert.rejects(sign(at.publisher, PROBE, { macos: app(at.dir, 'one', PROBE.id) }), /expected org.rend.probe.updates/)
  const unsigned = app(at.dir, 'one')
  writeFileSync(join(unsigned, 'Contents/Info.plist'), 'changed')
  await assert.rejects(sign(at.publisher, PROBE, { macos: unsigned }), /codesign/)

  const installation = await at.open({ target: 'macos' })
  const offer = async text => {
    await sign(at.publisher, PROBE, { macos: app(at.dir, text) })
    return installation.activate({ source: at.source, launch: trialApp })
  }
  assert.equal((await offer('one')).presented, hash('one'))
  await installation.save(3)
  const two = await offer('two')
  assert.deepEqual([two.outcome, two.save, two.presented], ['updated', 3, hash('two')])
  execFileSync('codesign', ['--verify', '--strict', '--deep', two.path])
  const client = await openApp({ path: two.path, contract: contractOf(PROBE), save: 3 }, { keep: true })
  assert.deepEqual([client.closed(), client.receipt.presented, await client.readSave()], [false, hash('two'), 3])
  await client.close()
  assert.equal(client.closed(), true)
  const crash = await offer('crash')
  assert.deepEqual([crash.outcome, crash.reason], ['rolled-back', 'bad rules'])
  await assert.rejects(offer('unseen'), /never visible/)
  writeFileSync(join(two.path, 'Contents/extra'), '')
  assert.equal((await installation.start(trialApp)).presented, hash('one'))
})

// Browsers

let missing = false
try { await (await openBrowser()).close() } catch (error) { missing = error.message.split('\n')[0] }

for (const engine of ['chromium', 'webkit']) for (const project of [PROBE, DRIFT]) {
  test(`${engine}: ${project.title} activates signed pages and survives bad ones`, { skip: missing }, async t => {
    const browser = await openBrowser(engine)
    t.after(() => browser.close())
    const launch = trial(browser), hurried = trial(browser, { patience: 1000 })
    const at = lab(t, project)
    await at.create()
    const installation = await at.open()
    const offer = async (...args) => {
      await at.release(page(project, ...args))
      return installation.activate({ source: at.source, launch: args[1]?.includes('fill(0)') ? hurried : launch })
    }
    const one = await offer(0x102030)
    const pixels = Uint32Array.from({ length: project.width * project.height }, (_, i) => 0xff000000 | 0x102030 + i)
    assert.equal(one.presented, hash(new Uint8Array(pixels.buffer)), 'the receipt is not what the canvas shows')
    if (project.save) await installation.save(219)
    const two = await offer(0x405060)
    assert.equal(two.outcome, 'updated')
    assert.notEqual(two.presented, one.presented)
    const bad = [
      [[1, 'throw new Error("bad rules")'], /bad rules/], [[1, 'console.error("had to stop")'], /had to stop/],
      [[1, 'fetch("http://127.0.0.1:65000/").catch(() => {})'], /asked for http/],
      [[1, 'image.data.fill(0)'], /drew nothing|stopped drawing/], [[1, 'canvas.width = 20'], /draws 20x/],
    ]
    if (project.save) bad.push([[1, `localStorage.setItem("${project.save.web}", "1")`], /changed the save/])
    for (const [args, reason] of bad) {
      const result = await offer(...args)
      assert.equal(result.outcome, 'rolled-back')
      assert.match(result.reason, reason)
    }
    const back = await installation.start(launch)
    assert.deepEqual([back.presented, back.save], [two.presented, project.save ? 219 : null])
  })
}

for (const engine of ['chromium', 'webkit']) test(`${engine}: a static WebGL picture can outlive its drawing buffer`, { skip: missing }, async t => {
  const browser = await openBrowser(engine)
  t.after(() => browser.close())
  const path = join(lab(t).dir, 'Probe.html')
  const launch = () => trial(browser, { patience: 2000 })({ path, contract: contractOf(PROBE), save: null })
  const image = (split, overlay = '') => writeFileSync(path, `<!doctype html><body style="margin:0"><main id="app">
    <canvas id="game" width="64" height="36" style="display:block"></canvas>${overlay}</main>
    <script>
      const gl = document.querySelector('canvas').getContext('webgl2', { alpha: false })
      gl.clearColor(1,0,0,1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(32,0,32,36)
      if (${split}) gl.clearColor(0,1,0,1)
      gl.clear(gl.COLOR_BUFFER_BIT)
    </script>`)
  image(true)
  const pixels = Uint32Array.from({ length: 64 * 36 }, (_, i) => i % 64 < 32 ? 0xff0000ff : 0xff00ff00)
  assert.equal((await launch()).presented, hash(new Uint8Array(pixels.buffer)))
  image(false)
  await assert.rejects(launch(), /drew nothing|stopped drawing/)
  image(false, '<output style="position:absolute;inset:0">Error</output>')
  await assert.rejects(launch(), /drew nothing|stopped drawing/)
})

test('an open game follows its feed and keeps progress made during a trial', { skip: missing }, async t => {
  const at = lab(t)
  await at.create()
  const browser = await openBrowser()
  t.after(() => browser.close())
  const count = `const slot = '${PROBE.save.web}'
    window.earn = () => localStorage.setItem(slot, Number(localStorage.getItem(slot)) + 1)`
  await at.release(page(PROBE, 1, count))
  const installation = await at.open()
  await installation.activate({ source: at.source, launch: trial(browser) })

  const notes = []
  const until = async outcome => {
    for (const end = Date.now() + 30_000; !notes.some(note => note.outcome === outcome); await sleep(20)) {
      assert.ok(Date.now() < end, `no ${outcome} in ${JSON.stringify(notes)}`)
    }
    return notes.splice(0).find(note => note.outcome === outcome)
  }
  const game = () => browser.contexts()[0].pages()[0]
  const following = play(installation, {
    source: at.source, open: release => openPage(browser, release), launch: trial(browser), note: note => notes.push(note),
  })
  await until('started')
  const first = game()
  await first.evaluate(() => window.earn())

  await at.release(page(PROBE, 2, 'throw new Error("bad rules")'))
  await until('rolled-back')
  assert.equal(game(), first, 'a failed trial replaced the running page')
  await first.evaluate(() => window.earn())

  await at.release(page(PROBE, 3, count))
  await until('updated')
  assert.equal((await until('started')).save, 2)
  assert.ok(first.isClosed())
  await game().evaluate(() => window.earn())
  await withdraw(at.publisher, PROBE.name, 1)
  await until('withdrawn')
  assert.equal((await until('started')).save, 3)

  // Progress in the last moment before the window closes is not lost.
  await game().evaluate(() => { window.earn(); window.earn() })
  await game().close()
  await following
  assert.deepEqual([installation.status().sequence, installation.status().save], [4, 5])
})

test('the page opens offline with its save, then forgets everything', { skip: missing }, async t => {
  const browser = await openBrowser()
  t.after(() => browser.close())
  const at = lab(t)
  const path = join(at.dir, 'Probe.html')
  writeFileSync(path, page(PROBE, 5))
  const client = await openPage(browser, { path, contract: contractOf(PROBE), save: 8 })
  assert.equal(client.receipt.save, 8)
  await client.close()
  assert.equal((await openPage(browser, { path, contract: contractOf(PROBE), save: null })).receipt.save, null)
})

test('the command line explains misuse without touching anything', async () => {
  const run = (...args) => {
    try {
      return { code: 0, text: execFileSync(process.execPath, [fileURLToPath(MODULE), ...args], { encoding: 'utf8', stdio: 'pipe' }) }
    } catch ({ status, stdout, stderr }) { return { code: status, text: stdout + stderr } }
  }
  assert.match(run('help').text, /activate GAME/)
  for (const args of [[], ['publish', 'probe'], ['create'], ['create', '../probe'], ['rollback', 'probe'], ['rollback', 'probe', '0'],
    ['sign', 'probe', '--targets', 'ios'], ['sign', 'probe', '--browser', 'webkit'], ['play', 'probe', '--browser', 'ie'], ['status', 'probe', 'x'],
    ['activate', 'probe', '--target', 'ios'], ['play', 'probe', '--target', 'macos', '--browser', 'webkit'],
    ['sign', 'probe', '--target', 'web']]) {
    assert.equal(run(...args).code, 2, args.join(' '))
  }
  const { code, text } = run('status', 'no_such_game', '--json')
  assert.equal(code, 1)
  assert.equal(JSON.parse(text.split('\n')[0]).ok, false)
  assert.ok(!existsSync(new URL('../../.rend/updates/no_such_game', import.meta.url)))
})
