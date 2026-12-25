// The small document that survives a restart.
//
//   { format, highest: { sequence, digest, status }, active: { head, save }, previous: null or like active }
//
// `highest` is the newest update this device has accepted, installed or not. Its status is `trial`
// from before the update first runs until it is confirmed, so a trial found at boot was interrupted.
import { openHead } from './bundles.mjs'
import { checkSave } from './checkpoint.mjs'

const FORMAT = 1
const STATUSES = ['seen', 'trial', 'failed']
const DIGEST = /^[0-9a-f]{64}$/

export const highestFrom = ({ sequence, digest }, status = 'seen') => ({ sequence, digest, status })

/// Refuses a downgrade, or a second build under a sequence this device has already seen.
export function checkSequence({ sequence, digest }, highest) {
  if (sequence < highest.sequence) {
    throw new Error(`update ${sequence} is older than ${highest.sequence}, which this device has seen`)
  }
  if (sequence === highest.sequence && digest !== highest.digest) {
    throw new Error(`this device has seen a different update ${sequence}`)
  }
}

export function checkExpiry({ sequence, manifest }, time) {
  if (!(time < manifest.expires)) throw new Error(`update ${sequence} has expired`)
}

export function encodeRecord({ highest, active, previous }) {
  const encode = ({ build, save }) => ({ head: build.head, save })
  return { format: FORMAT, highest, active: encode(active), previous: previous && encode(previous) }
}

/// Authenticates every head in a stored document. A damaged document is an error, never a fresh
/// install, because that would forget the highest sequence and lose the save.
export async function openRecord(stored, key, profile, { verify, readSave = checkSave } = {}) {
  const openEntry = entry => openInstalled(entry, checkHighest(stored.highest), key, profile, verify, readSave)
  try {
    checkKeys('the record', stored, ['format', 'highest', 'active', 'previous'])
    if (stored.format !== FORMAT) throw new Error(`the format must be ${FORMAT}`)
    const highest = checkHighest(stored.highest)
    const active = await openEntry(stored.active)
    const previous = stored.previous === null ? null : await openEntry(stored.previous)
    return { highest, active, previous }
  } catch (cause) {
    throw new Error(`cannot trust the installed game's record: ${cause.message}`, { cause })
  }
}

function checkHighest(highest) {
  checkKeys('highest', highest, ['sequence', 'digest', 'status'])
  const { sequence, digest, status } = highest
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('the highest sequence is invalid')
  if (typeof digest !== 'string' || !DIGEST.test(digest)) throw new Error('the highest digest is invalid')
  if (!STATUSES.includes(status)) throw new Error('the highest status is unknown')
  return { sequence, digest, status }
}

async function openInstalled(entry, highest, key, profile, verify, readSave) {
  checkKeys('an installed game', entry, ['head', 'save'])
  if (typeof entry.head !== 'string') throw new Error('an installed game has no head')
  const build = await openHead(new TextEncoder().encode(entry.head), key, verify)
  const { title, channel } = build.manifest
  if (title !== profile.title || channel !== profile.channel) {
    throw new Error(`it is for ${title} on ${channel}, this shell is ${profile.title} on ${profile.channel}`)
  }
  if (build.sequence > highest.sequence) {
    throw new Error(`game ${build.sequence} is installed, but the highest sequence is ${highest.sequence}`)
  }
  if (build.sequence === highest.sequence && build.digest !== highest.digest) {
    throw new Error(`the highest digest does not match installed game ${build.sequence}`)
  }
  return { build, save: readSave(entry.save) }
}

function checkKeys(what, value, names) {
  if (value === null || typeof value !== 'object') throw new Error(`${what} is not an object`)
  if (Object.keys(value).length !== names.length || !names.every(name => Object.hasOwn(value, name))) {
    throw new Error(`${what} must have exactly ${names.join(', ')}`)
  }
}
