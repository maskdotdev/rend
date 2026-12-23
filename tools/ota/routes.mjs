// Explains how a checked manifest could reach each shell and platform. This is
// advice for the exporter. It grants no permission, and only the internal test
// channel can take an update over the air.
const ROLES = ['game', 'lake', 'atlas', 'material']
const TARGETS = ['macOS', 'Linux', 'Windows', 'Web', 'iOS', 'Android', 'Xbox', 'PS4', 'Switch']
const CONSOLES = ['Xbox', 'PS4', 'Switch']
const OPEN_CHANNEL = 'internal'

// The packager writes these exact profiles into the two installed shells.
const native = { title: 'wispwake', channel: OPEN_CHANNEL, shell: 1, abi: 2, protocol: 1, save: 1,
                 capabilities: ['material', 'sprites', 'wasm'] }
export const PROFILES = { native, web: { ...native, shell: 2 } }
const NATIVE = { ...native, name: 'native' }
const WEB = { ...PROFILES.web, name: 'web' }
export const OLD = { ...NATIVE, name: 'old', capabilities: ['material', 'sprites'] }

const list = words => new Intl.ListFormat('en-GB').format(words)

/** Compares two checked manifests. `before` is null for a new install. */
export function changeReport(before, after, profiles = [NATIVE, WEB, OLD]) {
  if (before) checkSequence(before, after)
  const changes = ROLES.filter(role => !before || !sameFile(before.files[role], after.files[role]))
  const kind = changes.includes('game') ? 'logic' : changes.length ? 'assets' : 'metadata'
  const summary = summarize(before, after, changes, kind)
  // A profile passed in describes one local shell. It adds nothing to what the
  // released platforms can run, so those always compare with the current shells.
  const blocked = [WEB, NATIVE].map(shell => mismatches(after, shell)).sort((a, b) => a.length - b.length)[0]
  return {
    changes,
    kind,
    targets: TARGETS.map(target => {
      const { route, next } = releaseRoute(target, kind, blocked)
      return { target, route, reason: summary + ' ' + next }
    }),
    shells: profiles.map((profile, index) => {
      const name = profile.name ?? 'profile-' + (index + 1)
      checkProfile(name, profile)
      const { route, next } = shellRoute(profile, mismatches(after, profile))
      return { name, route, reason: summary + ' ' + next }
    }),
  }
}

/** Returns printable text, with each reason on its own line. */
export function formatReport({ changes, kind, targets, shells }) {
  const entry = (name, { route, reason }) => ['  ' + name + ': ' + route, '    ' + reason]
  return [
    'Change: ' + kind,
    'Files: ' + (changes.join(', ') || 'none'),
    ...(shells.length ? ['', 'Local shells', ...shells.flatMap(shell => entry(shell.name, shell))] : []),
    '', 'Release targets', ...targets.flatMap(target => entry(target.target, target)),
  ].join('\n')
}

// An installed shell refuses an older sequence, or a second head that reuses one.
function checkSequence(before, after) {
  if (after.sequence > before.sequence) return
  if (after.sequence === before.sequence && JSON.stringify(after) === JSON.stringify(before)) return
  throw new Error(`Sequence ${after.sequence} must be newer than ${before.sequence}. Installed shells would refuse this ${after.action}.`)
}

function checkProfile(name, profile) {
  for (const field of ['title', 'channel']) {
    if (typeof profile[field] !== 'string') throw new Error(`Shell ${name} has no ${field}.`)
  }
  for (const field of ['shell', 'abi', 'protocol', 'save']) {
    if (!Number.isSafeInteger(profile[field])) throw new Error(`Shell ${name} needs a whole number for ${field}.`)
  }
  if (!Array.isArray(profile.capabilities)) throw new Error(`Shell ${name} has no capabilities list.`)
}

const sameFile = (a, b) => a.sha256 === b.sha256 && a.size === b.size

function summarize(before, after, changes, kind) {
  const subject = after.action === 'withdraw' ? 'This withdrawal' : 'This update'
  if (!before) return subject + ' is a new install with game logic.'
  if (kind === 'logic') return subject + ' changes game logic.'
  if (kind === 'assets') return `${subject} changes only ${list(changes)}.`
  return subject + ' changes no files.'
}

// Everything that stops this shell from taking the package, not just the first.
function mismatches(manifest, profile) {
  const { min, max } = manifest.shell
  const missing = manifest.capabilities.filter(name => !profile.capabilities.includes(name))
  const omitted = native.capabilities.filter(name => !manifest.capabilities.includes(name))
  const differs = (label, field) => profile[field] !== manifest[field] && `${label} ${profile[field]} instead of ${manifest[field]}`
  return [
    differs('title', 'title'),
    differs('channel', 'channel'),
    manifest.channel !== OPEN_CHANNEL && `channel ${manifest.channel} is not open for updates`,
    (profile.shell < min || profile.shell > max) &&
      `shell ${profile.shell} instead of ${min === max ? min : min + ' to ' + max}`,
    differs('game ABI', 'abi'),
    differs('protocol', 'protocol'),
    differs('save format', 'save'),
    missing.length > 0 && 'no ' + missing.join(' or '),
    omitted.length > 0 && 'package does not declare ' + omitted.join(' or '),
  ].filter(Boolean)
}

function shellRoute(profile, blocked) {
  if (blocked.length) {
    return { route: 'shell-update', next: `This shell cannot take it: ${blocked.join(', ')}. Install a compatible shell first.` }
  }
  return { route: 'ota', next: `Shell ${profile.shell} meets every requirement. Internal testing only.` }
}

function releaseRoute(target, kind, blocked) {
  if (blocked.length) {
    return { route: 'shell-update', next: `Current shells cannot take it: ${blocked.join(', ')}. Ship a compatible shell for ${target} first.` }
  }
  const closed = `No ${target} release channel is authorized.`
  if (kind === 'logic') return { route: 'platform-update', next: closed + ' Bundle it in a platform release.' }
  if (kind === 'metadata') return { route: 'review', next: closed + ' Review the release details first.' }
  if (CONSOLES.includes(target)) {
    return { route: 'platform-update', next: `Rend has no ${target} shell or approved content channel. Bundle it in a platform release.` }
  }
  return { route: 'review', next: closed + ' Review the content and the channel first.' }
}
