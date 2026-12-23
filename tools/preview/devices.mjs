// Transport to a simulator's private app directory. Never select hardware or
// choose between multiple running devices on the developer's behalf.
import { execFile } from 'node:child_process'
import { copyFile, mkdir, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const APP = 'org.rend.preview'
const ARTIFACT = /^[a-f0-9]{16}\.(wasm|vert|frag|png)$/
// The same names as a shell pattern. It leaves tickets, captures and everything else alone.
const EVERY_ARTIFACT = ['wasm', 'vert', 'frag', 'png'].map(type => '[0-9a-f]'.repeat(16) + '.' + type).join(' ')
const exec = promisify(execFile)
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
const adb = sdk ? join(sdk, 'platform-tools', 'adb') : 'adb'

async function run(file, args, input, binary = false) {
  const result = exec(file, args, { timeout: 30000, maxBuffer: 64 << 20, encoding: binary ? 'buffer' : 'utf8' })
  result.child.stdin.on('error', () => {}) // report failures through the command exit status
  result.child.stdin.end(input)
  const { stdout } = await result
  return binary ? stdout : stdout.trim()
}

export function artifactNames(names) {
  if (!names.every(name => ARTIFACT.test(name))) throw new Error('Invalid mobile artifact name.')
  return names
}

export function choose(devices, variable, requested, kind) {
  const matching = requested ? devices.filter(d => d === requested) : devices
  if (matching.length !== 1) {
    throw new Error(`Start one ${kind}, or select a running one with ${variable}. Found ${devices.join(', ') || 'none'}.`)
  }
  return matching[0]
}

const sim = (...args) => run('xcrun', ['simctl', ...args])

export async function simulatorID() {
  const { devices } = JSON.parse(await sim('list', 'devices', 'booted', '-j'))
  const list = Object.entries(devices).filter(([name]) => name.includes('.iOS-'))
    .flatMap(([, sims]) => sims.map(s => s.udid))
  return choose(list, 'REND_IOS_UDID', process.env.REND_IOS_UDID, 'iOS simulator')
}

async function iphone(root) {
  const id = await simulatorID()
  let folder
  // One at a time, so a failure leaves no removal running behind it.
  async function remove(names) {
    for (const name of artifactNames(names)) await rm(join(folder, name), { force: true })
  }
  return {
    async install(port) {
      await sim('install', id, join(root, 'ios/RendPreview.app'))
      const home = await sim('get_app_container', id, APP, 'data')
      folder = join(home, 'Documents/rend-preview')
      await mkdir(folder, { recursive: true, mode: 0o700 })
      return port
    },
    // Each session stages its own artifacts, so whatever an earlier one left is stale.
    async start(ticket) {
      await remove((await readdir(folder)).filter(name => ARTIFACT.test(name)))
      await writeFile(join(folder, 'connect'), ticket, { mode: 0o600 })
      await sim('launch', '--terminate-running-process', id, APP)
    },
    send: (source, name) => copyFile(source, join(folder, name)),
    remove,
    async capture(name) {
      const file = join(folder, name)
      const pixels = await readFile(file)
      await unlink(file)
      return pixels
    },
    async dispose() {},
  }
}

export async function emulatorID() {
  const list = (await run(adb, ['devices'])).split('\n')
    .map(s => /^(emulator-\d+)\s+device\b/.exec(s)?.[1]).filter(Boolean)
  return choose(list, 'ANDROID_SERIAL', process.env.ANDROID_SERIAL, 'Android arm64 emulator')
}

async function android(root) {
  const id = await emulatorID()
  const command = (...args) => run(adb, ['-s', id, ...args])
  // Only validated artifact names, numeric request IDs and fixed commands reach this shell.
  const files = (line, input, binary) => run(adb, ['-s', id, 'shell', '-T',
    `run-as ${APP} sh -c 'mkdir -p files/rend-preview && cd files/rend-preview && ${line}'`], input, binary)
  let reverse
  return {
    async install(port) {
      await command('install', '-r', join(root, 'android/RendPreview.apk'))
      const remote = Number(await command('reverse', 'tcp:0', 'tcp:' + port))
      if (!Number.isInteger(remote) || remote < 1 || remote > 65535) throw new Error('adb could not forward the preview port.')
      reverse = 'tcp:' + remote
      return remote
    },
    // Sweeping an earlier session's artifacts shares the ticket's adb call.
    async start(ticket) {
      await files(`rm -f ${EVERY_ARTIFACT} && cat > connect`, ticket)
      const output = await command('shell', 'am', 'start', '-S', '-n', APP + '/.MainActivity')
      if (output.includes('Error:')) throw new Error(output)
    },
    async send(source, name) {
      await files('cat > ' + name, await readFile(source))
    },
    async remove(names) {
      await files('rm -f ' + artifactNames(names).join(' '))
    },
    capture: name => files(`cat ${name} && rm ${name}`, undefined, true),
    async dispose() {
      if (reverse) await command('reverse', '--remove', reverse)
    },
  }
}

// Compile only after checking that the requested simulators are actually running.
export async function prepareDevices(root, targets) {
  const directory = join(root, '.rend/mobile')
  const devices = new Map()
  for (const name of targets) devices.set(name, await (name === 'ios' ? iphone : android)(directory))
  const build = exec(join(root, 'tools/build-mobile'), targets, { cwd: root, timeout: 540000, maxBuffer: 16 << 20 })
  build.child.stdout.pipe(process.stderr, { end: false })
  build.child.stderr.pipe(process.stderr, { end: false })
  await build
  return devices
}
