// Runs `./rend ota`. The project in project.mjs owns keys, builds and releases, and lab.mjs owns
// the running servers and window. This file checks arguments and prints what they return.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)))
const EXAMPLES = ['source', 'aurora', 'bonus', 'broken', 'lights']

const HELP = `Usage  ./rend ota game COMMAND GAME [options]
       ./rend ota COMMAND [options]

Use ./rend ota game help for any game listed by ./rend games.
  ./rend ota game create foxfire
  ./rend ota game sign foxfire --targets web,macos
  ./rend ota game activate foxfire --target web

The commands below run the Wispwake update lab on this computer. The feed, keys and shells are for
internal testing on 127.0.0.1 only. Nothing here can publish to players or stores.

  init             create the project, its keys, the base release and both shells
  start            open the game natively and on the web, running init if needed
  status           show the addresses, the current offer and the last native receipt
  publish          sign the game in this checkout as the next update
  rollback N       sign the files of earlier sequence N under a new sequence
  report           explain how the current offer could reach each platform
  stop             stop the servers and the native window, keeping all files
  help             show this help

  --example NAME   publish a prepared example instead of this checkout
                     aurora   new art and material
                     bonus    aurora with a new scoring rule
                     broken   bonus that refuses every existing save
                     lights   bonus that needs a feature no shell has
                     source   this checkout (default)
  --no-open        start without opening a browser
  --port PORT      web port for init, or for the first start (default any free port)
  --feed-port PORT
                   feed port for init, or for the first start (default any free port)
  --dir DIR        project folder (default .rend/ota in this checkout)
  --json           print one JSON object on stdout
  -h, --help       show this help

Walkthrough
  ./rend ota start
  ./rend ota publish --example aurora
  ./rend ota rollback 1
  ./rend ota stop

Running shells poll the feed and decide for themselves. A publish or rollback only
changes the offer. Status shows what the native shell last reported and cannot see
the browser. The shell named old is a sample without Wasm, so it refuses every release.

Exit status is 0 for success, 1 for a failed command and 2 for invalid usage.
`

const OPTIONS = {
  dir: { type: 'string' },
  example: { type: 'string' },
  'feed-port': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  json: { type: 'boolean' },
  'no-open': { type: 'boolean' },
  port: { type: 'string' },
}

// The options each command accepts besides --dir and --json.
const COMMANDS = {
  init: { run: init, options: ['port', 'feed-port'] },
  start: { run: start, options: ['port', 'feed-port', 'no-open'] },
  status: { run: status },
  publish: { run: publish, options: ['example'] },
  rollback: { run: rollback },
  report: { run: report },
  stop: { run: stop },
}

class UsageError extends Error {}

function parse(argv) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch (error) {
    if (!error.code?.startsWith('ERR_PARSE_ARGS')) throw error
    throw new UsageError(error.message.split(/\n|\. /)[0])
  }
  const { values, positionals: [name, ...rest] } = parsed
  if (values.help || name === 'help') return { help: true }

  const names = Object.keys(COMMANDS).join(', ')
  if (name === undefined) throw new UsageError(`Choose a command from ${names}`)
  if (!Object.hasOwn(COMMANDS, name)) throw new UsageError(`Unknown command '${name}'. Choose from ${names}`)
  const allowed = ['dir', 'json', ...COMMANDS[name].options ?? []]
  const extra = Object.keys(values).find(option => !allowed.includes(option))
  if (extra) throw new UsageError(`${name} does not accept --${extra}`)

  let sequence
  if (name === 'rollback') {
    if (rest.length !== 1) throw new UsageError('rollback needs one sequence, for example ./rend ota rollback 1')
    sequence = integer(rest[0], 'The sequence', 1, Number.MAX_SAFE_INTEGER)
  } else if (rest.length) {
    throw new UsageError(`${name} takes no arguments, got '${rest.join(' ')}'`)
  }

  const { example = 'source', dir } = values
  if (!EXAMPLES.includes(example)) throw new UsageError(`Choose --example from ${EXAMPLES.join(', ')}, not '${example}'`)
  if (dir === '') throw new UsageError('--dir needs a folder')
  const [port, feedPort] = ['port', 'feed-port'].map(option =>
    values[option] === undefined ? undefined : integer(values[option], `--${option}`, 1024, 65535))
  if (port && port === feedPort) throw new UsageError('--port and --feed-port must differ')

  return {
    name, sequence, example, port, feedPort,
    dir: dir === undefined ? join(root, '.rend/ota') : resolve(dir),
    open: !values['no-open'],
    note: text => values.json || process.stderr.write(text + '\n'),
    // A hint must lead back to the same project.
    hint: args => `./rend ota ${args}` + (dir === undefined ? '' : ` --dir '${resolve(dir).replaceAll("'", "'\\''")}'`),
  }
}

function integer(text, label, min, max) {
  const value = /^[1-9]\d*$/.test(text) ? Number(text) : NaN
  if (!(value >= min && value <= max)) {
    throw new UsageError(`${label} must be a whole number from ${min} to ${max}, not '${text}'`)
  }
  return value
}

// Loaded on use, so help and usage errors need no SQLite and no build tools.
const project = () => import('./project.mjs')
const lab = () => import('./lab.mjs')

async function prepare({ dir, port, feedPort, note }) {
  if (!existsSync(dir)) note(`Creating the update project in ${dir}. This builds the game and the native shell.`)
  const ready = await (await project()).prepare(root, dir, { port, feedPort })
  // An existing project keeps its ports. Starting on others in silence would mislead.
  for (const [option, wanted, origin] of [['--port', port, ready.url], ['--feed-port', feedPort, ready.feed]]) {
    if (wanted && Number(new URL(origin).port) !== wanted) {
      throw new Error(`This project is already set up at ${origin}, so ${option} ${wanted} cannot apply. Use another --dir.`)
    }
  }
  return ready
}

async function init(options) {
  const { url, feed } = await prepare(options)
  return [{ url, feed }, table(`The update project is ready in ${options.dir}`, [['Web', url], ['Feed', feed]],
    `Nothing is running yet. Next, ${options.hint('start')}`)]
}

async function start(options) {
  await prepare(options)
  const state = await (await lab()).start(options.dir, { open: options.open })
  if (!state.running) throw new Error('The servers did not stay running.')
  return [state, table('The update servers are running.', addresses(state),
    `Next, ${options.hint('publish --example aurora')}`)]
}

async function status({ dir }) {
  const [{ status }, { inspect }] = await Promise.all([lab(), project()])
  const [state, offer] = await Promise.all([status(dir), inspect(dir)])
  const { manifest, report } = offer
  const expired = manifest.expires <= Date.now() ? ', expired, so publish again' : ''
  return [{ ...state, ...offer }, table(
    state.running ? 'The update servers are running.' : 'The update servers are stopped.',
    [...addresses(state), ['Offer', `sequence ${manifest.sequence}, ${manifest.action}${expired}`],
      ['Changed', report.changes.join(', ') || 'no files']],
    'The browser does not report here. Its own page shows what it runs.')]
}

async function publish({ dir, example, note, hint }) {
  note(example === 'source' ? 'Building this checkout.' : `Building the ${example} example.`)
  const offer = await (await project()).offer(root, dir, example)
  return [offer, offerText(`Published ${example} as sequence ${offer.manifest.sequence}.`, offer, hint)]
}

async function rollback({ dir, sequence, hint }) {
  const offer = await (await project()).rollback(dir, sequence)
  return [offer, offerText(`Published the files of sequence ${sequence} again as sequence ${offer.manifest.sequence}.`, offer, hint)]
}

async function report({ dir }) {
  const [{ inspect }, { formatReport }] = await Promise.all([project(), import('./routes.mjs')])
  const offer = await inspect(dir)
  return [offer, `Sequence ${offer.manifest.sequence}, ${offer.manifest.action}\n${formatReport(offer.report)}`]
}

async function stop({ dir }) {
  const state = await (await lab()).stop(dir)
  if (state?.running) throw new Error('The update servers are still running.')
  return [{ ...state, running: false }, `The update servers are stopped. The project stays in ${dir}`]
}

function addresses({ url, feed, native }) {
  const detail = native?.error ?? native?.reason
  const receipt = native && [`sequence ${native.sequence ?? 'unknown'}`, native.outcome, detail]
    .filter(part => typeof part === 'string').join(', ')
  return [['Web', url], ['Feed', feed], ['Native', receipt ? `last receipt ${receipt}` : 'no receipt']]
}

function offerText(title, { manifest, report }, hint) {
  const size = roles => roles.reduce((sum, role) => sum + manifest.files[role].size, 0).toLocaleString('en-US')
  const shells = fits => report.shells.filter(({ route }) => (route === 'ota') === fits).map(({ name }) => name).join(', ')
  return table(title, [
    ['Changed', report.changes.join(', ') || 'no files'],
    ['Size', `${size(report.changes)} bytes changed, ${size(Object.keys(manifest.files))} bytes in all`],
    ['Fits', shells(true) || 'no local shell'],
    ['Does not fit', shells(false) || 'no local shell'],
  ], `This compares requirements only. Running shells poll the feed and decide for themselves.
See the native result with ${hint('status')} and the reasons with ${hint('report')}`)
}

function table(title, rows, footer) {
  return [title, ...rows.map(([label, value]) => `  ${label.padEnd(12)}  ${value}`), footer].join('\n')
}

async function main(argv) {
  const json = argv.includes('--json')
  try {
    const options = parse(argv)
    if (options.help) return print(json, { help: HELP }, HELP.trimEnd())
    const [major, minor] = process.versions.node.split('.').map(Number)
    if (major < 22 || (major === 22 && minor < 16)) {
      throw new Error(`Updates need Node.js 22.16 or newer. This is ${process.versions.node}.`)
    }
    const { name, dir, hint } = options
    if (!['init', 'start'].includes(name) && !existsSync(dir)) {
      throw new Error(`There is no update project in ${dir}. Create it with ${hint('init')}`)
    }
    const [value, text] = await COMMANDS[name].run(options)
    print(json, { dir, ...value }, text)
  } catch (error) {
    const usage = error instanceof UsageError
    process.exitCode = usage ? 2 : 1
    if (json) return process.stdout.write(JSON.stringify({ ok: false, error: error.message }) + '\n')
    process.stderr.write(`rend: ${error.message}\n${usage ? 'Run ./rend ota help for usage.\n' : ''}`)
  }
}

function print(json, value, text) {
  process.stdout.write((json ? JSON.stringify({ ok: true, ...value }) : text) + '\n')
}

await main(process.argv.slice(2))
