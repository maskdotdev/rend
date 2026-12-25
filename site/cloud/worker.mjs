// The only write path is a short lived identity from this repository's release job.
// A commit can publish static files here. It cannot deploy code into the Worker,
// change routes, or read or write another Cloudflare resource.
import { createRemoteJWKSet, jwtVerify } from "jose"

const issuer = "https://token.actions.githubusercontent.com"
const keys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"))
const audience = "https://rend.unyth.com/_publish"
const repo = "maskdotdev/rend"
const ref = "refs/heads/main"
const digest = /^[0-9a-f]{64}$/
const maxSize = 25 * 1024 * 1024
const noCache = { "Cache-Control": "no-store" }
const error = (status, message) => new Response(message, { status, headers: noCache })

export function permitted(payload) {
  return (
    payload.repository_id === "1510917411" &&
    payload.repository_owner_id === "169849706" &&
    payload.repository === repo &&
    payload.ref === ref &&
    payload.workflow_ref === repo + "/.github/workflows/site.yml@" + ref &&
    ["push", "workflow_dispatch"].includes(payload.event_name) &&
    /^[0-9a-f]{40}$/.test(payload.sha) &&
    payload.workflow_sha === payload.sha &&
    /^[0-9]{1,18}$/.test(payload.run_id) &&
    /^[0-9]{1,5}$/.test(payload.run_attempt)
  )
}

async function identity(req) {
  const token = req.headers.get("Authorization")?.match(/^Bearer ([a-zA-Z0-9_.-]+)$/)?.[1]
  if (!token || token.length > 12000) return null
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "nbf"],
      maxTokenAge: "6m",
      clockTolerance: 5,
    })
    return permitted(payload) ? payload : null
  } catch {
    return null
  }
}

export function validFiles(files) {
  if (!files || typeof files !== "object" || Array.isArray(files) || Object.keys(files).length > 450)
    return false
  if (
    !["index.html", "site.mjs", "Rend-Studio.zip", "riftfall.html", "Grand-Siege.html"].every((name) =>
      Object.hasOwn(files, name),
    )
  )
    return false
  return Object.entries(files).every(
    ([name, file]) =>
      /^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,199}$/.test(name) &&
      !name.includes("..") &&
      !name.includes("//") &&
      digest.test(file?.sha256) &&
      Number.isInteger(file.bytes) &&
      file.bytes > 0 &&
      file.bytes <= maxSize,
  )
}

const activeKey = "live.json"
let live
async function release(bucket) {
  if (live && Date.now() < live.until) return live.data
  const object = await bucket.get(activeKey)
  const data = object ? await object.json() : null
  live = { data, until: Date.now() + 5000 }
  return data
}

export async function publish(req, bucket, claims) {
  if (!claims) return error(403, "No matching Rend release identity")
  const path = new URL(req.url).pathname
  const size = Number(req.headers.get("Content-Length"))
  if (!Number.isSafeInteger(size) || size < 1 || size > maxSize)
    return error(413, "Missing or invalid length")
  if (req.method === "PUT") {
    const hash = path.slice("/_publish/".length)
    if (!digest.test(hash)) return error(400, "Expected asset hash")
    // R2 checks a streaming upload against its digest before committing it.
    await bucket.put("assets/" + hash, req.body, { sha256: hash })
    return new Response(null, { status: 204 })
  }
  if (path !== "/_publish" || req.method !== "POST" || size > 128 * 1024)
    return error(400, "Expected a manifest")
  const { files, headers } = await req.json()
  if (
    !validFiles(files) ||
    typeof headers !== "string" ||
    headers.length > 16000 ||
    !headers.includes("Content-Security-Policy:")
  )
    return error(400, "Invalid release")
  const previous = await bucket.get(activeKey)
  const old = previous ? await previous.json() : null
  if (
    old &&
    (BigInt(old.run) > BigInt(claims.run_id) ||
      (old.run === claims.run_id && Number(old.attempt) > Number(claims.run_attempt)))
  )
    return error(409, "A newer build is already live")
  const pending = Object.entries(files).filter(
    ([name, file]) => old?.files[name]?.sha256 !== file.sha256 || old.files[name].bytes !== file.bytes,
  )
  const verified = await Promise.all(
    Array.from({ length: 5 }, async () => {
      while (pending.length) {
        const [, file] = pending.shift()
        const asset = await bucket.head("assets/" + file.sha256)
        if (!asset || asset.size !== file.bytes) return false
      }
      return true
    }),
  )
  if (verified.includes(false)) return error(409, "Finish uploading every asset first")
  const info = { commit: claims.sha, run: claims.run_id, attempt: claims.run_attempt }
  const body = JSON.stringify({ ...info, files, headers })
  await bucket.put("releases/" + info.run + "-" + info.attempt + ".json", body)
  const changed = await bucket.put(activeKey, body, {
    onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: "*" },
  })
  if (!changed) return error(409, "Concurrent release, please retry")
  live = undefined
  return Response.json(info, { headers: noCache })
}

const types = {
  html: "text/html; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  wasm: "application/wasm",
  json: "application/json",
  woff2: "font/woff2",
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
  jpg: "image/jpeg",
  zip: "application/zip",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  blood: "text/plain; charset=utf-8",
  frag: "text/plain; charset=utf-8",
  vert: "text/plain; charset=utf-8",
  wav: "audio/wav",
  mp3: "audio/mpeg",
}
export function responseHeaders(manifest, name) {
  const headers = new Headers({
    "Content-Type": types[name.split(".").at(-1)] || "application/octet-stream",
    "Cache-Control": "public, max-age=0, must-revalidate",
    ETag: '"' + manifest.files[name].sha256 + '"',
    "X-Rend-Commit": manifest.commit,
  })
  let apply = false
  for (const line of manifest.headers.split("\n")) {
    if (line.startsWith("/")) apply = line === "/*" || line === "/" + name
    else if (apply && line.includes(":")) {
      const at = line.indexOf(":")
      headers.set(line.slice(0, at).trim(), line.slice(at + 1).trim())
    }
  }
  return headers
}
async function serve(req, env, ctx) {
  const url = new URL(req.url)
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (!/^\/_publish(?:\/[0-9a-f]{64})?$/.test(url.pathname)) return error(404, "Not found")
    return publish(req, env.SITE, await identity(req))
  }
  const manifest = await release(env.SITE)
  if (url.pathname === "/release.json") {
    if (!manifest) return Response.json({ commit: null, files: {} }, { headers: noCache })
    const { commit, run, attempt, files } = manifest
    return Response.json({ commit, run, attempt, files }, { headers: noCache })
  }
  // The previously verified static deployment remains live during initial setup.
  if (!manifest) return env.ASSETS.fetch(req)
  if (["/day.webp", "/night.webp"].includes(url.pathname))
    return Response.redirect(url.origin + "/art" + url.pathname, 301)
  const name = url.pathname.slice(1) || "index.html"
  if (!Object.hasOwn(manifest.files, name)) return error(404, "Not found")
  const file = manifest.files[name]
  const headers = responseHeaders(manifest, name)
  if (req.headers.get("If-None-Match") === headers.get("ETag"))
    return new Response(null, { status: 304, headers })
  headers.set("Content-Length", file.bytes)
  if (req.method === "HEAD") return new Response(null, { headers })
  const key = new Request(url.origin + "/_asset/" + file.sha256)
  const cached = await caches.default.match(key)
  if (cached) return new Response(cached.body, { headers })
  const stored = await env.SITE.get("assets/" + file.sha256)
  if (!stored) return error(503, "Release asset unavailable")
  const content = new Response(stored.body, {
    headers: { "Cache-Control": "public, max-age=31536000", "Content-Length": file.bytes },
  })
  ctx.waitUntil(caches.default.put(key, content.clone()))
  return new Response(content.body, { headers })
}
export default { fetch: serve }
