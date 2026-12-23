// Keeps the installed web shell playable offline. It serves exactly the files this shell was
// assembled with. The update feed is another origin, and its requests pass through untouched.
//
// A new shell downloads into its own cache and waits until every page of the old one has closed,
// so no page ever mixes two shells. If any file is missing or changed, the old shell stays.

const SHELL = null // tools/ota/install.mjs replaces null with { id, files: { path: sha256 } }

const PREFIX = 'wispwake-shell-'
const CACHE = PREFIX + SHELL.id

self.addEventListener('install', event => event.waitUntil(install()))
self.addEventListener('activate', event => event.waitUntil(removeOldShells()))
self.addEventListener('fetch', event => {
  const { method, url } = event.request
  const { origin, pathname } = new URL(url) // a query such as ?paused=1 is for the page
  const path = pathname === '/index.html' ? '/' : pathname
  if (method !== 'GET' || origin !== self.location.origin || !Object.hasOwn(SHELL.files, path)) return
  event.respondWith(serve(path))
})

async function install() {
  const paths = Object.keys(SHELL.files)
  const responses = await Promise.all(paths.map(download)) // every file is checked before any is kept
  const existed = await caches.has(CACHE) // then an earlier registration may still serve from it
  const cache = await caches.open(CACHE)
  try {
    for (const [i, path] of paths.entries()) await cache.put(path, responses[i])
  } catch (error) {
    if (!existed) await caches.delete(CACHE)
    throw error
  }
}

async function removeOldShells() {
  for (const name of await caches.keys()) {
    if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name)
  }
}

async function serve(path) {
  const cache = await caches.open(CACHE)
  const kept = await cache.match(path)
  if (kept) return kept
  // Only cleared site data leads here. The same file may come back, but never a different one.
  const response = await download(path)
  await cache.put(path, response.clone()).catch(() => {})
  return response
}

async function download(path) {
  const response = await fetch(path, { cache: 'no-store', redirect: 'error' })
  if (response.status !== 200) throw new Error(`${path} failed with HTTP ${response.status}`)
  const digest = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer())
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  if (hash !== SHELL.files[path]) throw new Error(`${path} is not the file this shell was assembled with`)
  return response
}
