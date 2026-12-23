// Runs the update CLI against a stub project and lab in a scratch checkout. Reports are real.
// Usage: node --test tests/ota-cli.mjs
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { changeReport, formatReport } from '../tools/ota/routes.mjs'

const source = fileURLToPath(new URL('../tools/ota/', import.meta.url))
const url = 'http://127.0.0.1:4101'
const feed = 'http://127.0.0.1:4102'
const COMMANDS = ['init', 'start', 'status', 'publish', 'rollback', 'report', 'stop']

// Each stub records its arguments, then returns or throws what the test chose.
const STUB = `
import { appendFileSync } from 'node:fs'
const replies = JSON.parse(process.env.REPLIES)
const stub = name => async (...args) => {
  appendFileSync(process.env.CALLS, JSON.stringify([name, ...args]) + '\\n')
  if (replies[name]?.error) throw new Error(replies[name].error)
  return replies[name]
}
`
const stubs = names => STUB + names.map(name => `export const ${name} = stub('${name}')\n`).join('')

const digest = letter => letter.repeat(64)
const base = {
  format: 1, title: 'wispwake', channel: 'internal', sequence: 1, expires: Date.now() + 1e9, action: 'update',
  shell: { min: 1, max: 2 }, abi: 2, protocol: 1, save: 1, capabilities: ['material', 'sprites', 'wasm'],
  files: {
    game: { sha256: digest('a'), size: 1000 }, lake: { sha256: digest('b'), size: 2000 },
    atlas: { sha256: digest('c'), size: 3000 }, material: { sha256: digest('d'), size: 40 },
  },
}
const next = {
  ...base, sequence: 2,
  files: { ...base.files, lake: { sha256: digest('e'), size: 2500 }, material: { sha256: digest('f'), size: 50 } },
}
const offer = (manifest, previous = base) => ({ manifest, previous, report: changeReport(previous, manifest) })
const running = { running: true, url, feed, native: { sequence: 1, outcome: 'confirmed' } }

let root, dir, calls

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'rend-ota-cli-')))
  dir = join(root, '.rend/ota')
  calls = join(root, 'calls')
  mkdirSync(join(root, 'tools/ota'), { recursive: true })
  for (const name of ['cli.mjs', 'routes.mjs']) copyFileSync(join(source, name), join(root, 'tools/ota', name))
  writeFileSync(join(root, 'tools/ota/project.mjs'), stubs(['prepare', 'offer', 'rollback', 'inspect']))
  writeFileSync(join(root, 'tools/ota/lab.mjs'), stubs(['start', 'status', 'stop']))
})
after(() => rmSync(root, { recursive: true, force: true }))
beforeEach(() => {
  rmSync(join(root, '.rend'), { recursive: true, force: true })
  writeFileSync(calls, '')
})

function rend(args, replies = {}, cwd = root) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, 'tools/ota/cli.mjs'), ...args], {
    cwd, encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, CALLS: calls, REPLIES: JSON.stringify({ prepare: { url, feed }, ...replies }) },
  })
  return { status, stdout, stderr }
}
const called = () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
const ready = () => mkdirSync(dir, { recursive: true })

/** Runs with --json and returns the one object it printed, with the exit status. */
function json(args, replies, cwd) {
  const result = rend([...args, '--json'], replies, cwd)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout.split('\n').length, 2)
  return { status: result.status, body: JSON.parse(result.stdout) }
}

test('help covers every command and calls nothing', () => {
  for (const args of [['help'], ['--help'], ['-h'], ['publish', '--help']]) {
    const { status, stdout, stderr } = rend(args)
    assert.equal(status, 0)
    assert.equal(stderr, '')
    for (const name of COMMANDS) assert.match(stdout, new RegExp(`^  ${name} `, 'm'))
    assert.match(stdout, /internal testing on 127\.0\.0\.1 only/)
  }
  assert.match(json(['help']).body.help, /^Usage/)
  assert.deepEqual(called(), [])
})

test('invalid usage exits with 2 before any work', () => {
  ready()
  const cases = [
    [[], /Choose a command/],
    [['deploy'], /Unknown command 'deploy'/],
    [['toString'], /Unknown command/],
    [['init', 'now'], /takes no arguments, got 'now'/],
    [['init', '--port', '1023'], /--port must be a whole number from 1024 to 65535, not '1023'/],
    [['init', '--port='], /--port must be/],
    [['start', '--feed-port', '65536'], /--feed-port must be/],
    [['start', '--port', '4000', '--feed-port', '4000'], /must differ/],
    [['start', '--interval', '5'], /Unknown option '--interval'/],
    [['status', '--port', '4000'], /status does not accept --port/],
    [['publish', '--example', 'prod'], /Choose --example from source, aurora/],
    [['publish', '--no-open'], /publish does not accept --no-open/],
    [['status', '--dir='], /--dir needs a folder/],
    [['rollback'], /needs one sequence/],
    [['rollback', '1', '2'], /needs one sequence/],
    ...['0', '01', '1.5', '1e3', 'one', '9007199254740992'].map(text => [['rollback', text], /whole number/]),
  ]
  for (const [args, message] of cases) {
    const plain = rend(args)
    assert.equal(plain.status, 2, args.join(' '))
    assert.equal(plain.stdout, '')
    assert.match(plain.stderr, message)
    assert.match(plain.stderr, /ota help/)
    const { status, body } = json(args)
    assert.deepEqual([status, body.ok], [2, false])
    assert.match(body.error, message)
  }
  assert.deepEqual(called(), [])
})

test('init passes the chosen ports and starts nothing', () => {
  assert.deepEqual(json(['init', '--port', '4101', '--feed-port', '4102']), { status: 0, body: { ok: true, dir, url, feed } })
  assert.deepEqual(called(), [['prepare', root, dir, { port: 4101, feedPort: 4102 }]])
  const { stdout, stderr } = rend(['init'])
  assert.match(stderr, /Creating the update project/)
  assert.match(stdout, /Nothing is running yet/)
  assert.deepEqual(called()[1], ['prepare', root, dir, {}])
})

test('--dir follows the caller and stays in every hint', () => {
  const cwd = join(root, "it's here")
  mkdirSync(join(cwd, 'lab'), { recursive: true })
  const { stdout } = rend(['--dir', 'lab', 'init'], {}, cwd)
  assert.equal(called()[0][2], join(cwd, 'lab'))
  assert.ok(stdout.includes(`./rend ota start --dir '${root}/it'\\''s here/lab'`), stdout)
})

test('a port that an existing project does not use is refused', () => {
  ready()
  for (const [option, origin] of [['--port', url], ['--feed-port', feed]]) {
    const { status, body } = json(['start', option, '5000'], { start: running })
    assert.deepEqual([status, body.ok], [1, false])
    assert.ok(body.error.includes(origin) && body.error.includes(`${option} 5000`), body.error)
  }
  assert.ok(called().every(([name]) => name === 'prepare'))
})

test('start prepares first, then opens the browser unless told not to', () => {
  assert.deepEqual(json(['start'], { start: running }), { status: 0, body: { ok: true, dir, ...running } })
  rend(['start', '--no-open'], { start: running })
  assert.deepEqual(called().map(([name]) => name), ['prepare', 'start', 'prepare', 'start'])
  assert.deepEqual([called()[1], called()[3]], [['start', dir, { open: true }], ['start', dir, { open: false }]])

  const { stdout } = rend(['start'], { start: { ...running, native: null } })
  assert.match(stdout, /Native +no receipt/)
  assert.equal(json(['start'], { start: { ...running, running: false } }).body.ok, false)
})

test('status separates the offer from what the native shell reported', () => {
  ready()
  const replies = { status: running, inspect: offer(next) }
  const { status, stdout } = rend(['status'], replies)
  assert.equal(status, 0)
  for (const line of [url, feed, 'servers are running', 'sequence 2, update\n', 'lake, material\n',
    'last receipt sequence 1, confirmed\n', 'The browser does not report here']) assert.ok(stdout.includes(line), line)
  assert.deepEqual(json(['status'], replies), { status: 0, body: { ok: true, dir, ...running, ...offer(next) } })

  const quiet = rend(['status'], {
    status: { ...running, running: false, native: { sequence: 2, outcome: 'refused', reason: 'no lights' } },
    inspect: offer({ ...next, expires: 1 }),
  }).stdout
  assert.match(quiet, /servers are stopped/)
  assert.match(quiet, /sequence 2, refused, no lights/)
  assert.match(quiet, /expired, so publish again/)
})

test('publish summarizes the offer without claiming that a shell took it', () => {
  ready()
  const { status, stdout, stderr } = rend(['publish'], { offer: offer(next) })
  assert.equal(status, 0)
  assert.match(stderr, /Building this checkout/)
  assert.match(stdout, /^Published source as sequence 2\.$/m)
  assert.match(stdout, /Changed +lake, material$/m)
  assert.match(stdout, /Size +2,550 bytes changed, 6,550 bytes in all$/m)
  assert.match(stdout, /Fits +native, web$/m)
  assert.match(stdout, /Does not fit +old$/m)
  assert.match(stdout, /poll the feed and decide for themselves/)
  assert.doesNotMatch(stdout, /applied|installed/)

  const lights = offer({ ...next, capabilities: ['lights', 'material', 'sprites', 'wasm'] })
  assert.match(rend(['publish', '--example', 'lights'], { offer: lights }).stdout, /Does not fit +native, web, old$/m)
  assert.deepEqual(json(['publish', '--example', 'lights'], { offer: lights }), { status: 0, body: { ok: true, dir, ...lights } })
  assert.deepEqual(called().map(call => call.slice(1)),
    ['source', 'lights', 'lights'].map(example => [root, dir, example]))
})

test('rollback names both sequences', () => {
  ready()
  const withdrawal = offer({ ...base, sequence: 3, action: 'withdraw' }, next)
  const { stdout } = rend(['rollback', '1'], { rollback: withdrawal })
  assert.match(stdout, /files of sequence 1 again as sequence 3\./)
  assert.deepEqual(called(), [['rollback', dir, 1]])
})

test('report prints the full delivery advice', () => {
  ready()
  const inspect = offer(next)
  const { stdout } = rend(['report'], { inspect })
  assert.equal(stdout, `Sequence 2, update\n${formatReport(inspect.report)}\n`)
  assert.deepEqual(json(['report'], { inspect }), { status: 0, body: { ok: true, dir, ...inspect } })
})

test('stop reports only a real stop', () => {
  ready()
  const stopped = { ...running, running: false, native: null }
  assert.deepEqual(json(['stop'], { stop: stopped }), { status: 0, body: { ok: true, dir, ...stopped } })
  assert.match(rend(['stop'], { stop: stopped }).stdout, /servers are stopped/)
  assert.match(json(['stop'], { stop: running }).body.error, /still running/)
})

test('commands that need a project say how to create it', () => {
  for (const args of [['status'], ['publish'], ['rollback', '1'], ['report'], ['stop']]) {
    const { status, stderr } = rend(args)
    assert.equal(status, 1)
    assert.match(stderr, /There is no update project in .+\. Create it with \.\/rend ota init$/m)
  }
  assert.deepEqual(called(), [])
})

test('a failure keeps its message and exits with 1', () => {
  ready()
  const replies = { offer: { error: 'Built-in shaders changed.' } }
  assert.deepEqual(json(['publish'], replies), { status: 1, body: { ok: false, error: 'Built-in shaders changed.' } })
  const { status, stdout, stderr } = rend(['publish'], replies)
  assert.deepEqual([status, stdout], [1, ''])
  assert.match(stderr, /rend: Built-in shaders changed\.$/m)
  assert.doesNotMatch(stderr, /ota help/)
})
