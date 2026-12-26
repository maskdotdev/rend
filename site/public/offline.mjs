// Package the exact bytes currently running, the Rend web player and its
// local assets. No external dependencies or server are needed to open it.
import { games } from "./arcade.mjs"
import { recordings } from "./sound.mjs"

async function get(url) {
  const response = await fetch(url, { mode: "same-origin", redirect: "error" })
  if (!response.ok) throw Error("Could not package " + url)
  return response
}
function base64(data) {
  const bytes = new Uint8Array(data)
  let text = ""
  for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(text)
}
async function background(path) {
  // The installed presenter checks PNG dimensions before uploading. The
  // online path can share a decoded WebP with the rest of the page.
  const sky = new Image()
  sky.src = path
  await sky.decode()
  const canvas = document.createElement("canvas")
  canvas.width = sky.naturalWidth
  canvas.height = sky.naturalHeight
  canvas.getContext("2d").drawImage(sky, 0, 0)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"))
  return base64(await blob.arrayBuffer())
}
export async function portable(name, bytes, info) {
  const base = "/art/" + name
  const files = { name, info, wasm: base64(bytes), sounds: {} }
  const inputs = {
    vert: "/art/stage.vert",
    frag: base + ".frag",
    atlas: base + ".png",
  }
  const text = async (path) => (await get(path)).text()
  const binary = async (path) => base64(await (await get(path)).arrayBuffer())
  const [page, baseCSS, playCSS, program, sky] = await Promise.all([
    text("/play.html"),
    text("/base.css"),
    text("/play.css"),
    text("/standalone.js"),
    background(base + ".webp"),
    ...Object.entries(inputs).map(async ([key, path]) => {
      files[key] = await binary(path)
    }),
    ...recordings(games[name].cues).map(async (id) => {
      files.sounds[id] = await binary("/" + id + ".mp3")
    }),
  ])
  files.lake = sky
  const html = new DOMParser().parseFromString(page, "text/html")
  html.querySelectorAll("link,script").forEach((node) => node.remove())
  html.documentElement.dataset.theme = document.documentElement.dataset.theme
  const style = html.createElement("style")
  let css = baseCSS + "\n" + playCSS
  for (const font of ["/anton.woff2", "/manrope.woff2", "/ibm-plex-mono.woff2"]) {
    css = css.replaceAll(font, "data:font/woff2;base64," + (await binary(font)))
  }
  style.textContent = css
  html.head.append(style)
  const payload = html.createElement("script")
  payload.id = "packed"
  payload.type = "application/json"
  payload.textContent = JSON.stringify(files).replaceAll("<", "\\u003c")
  html.body.append(payload)
  const main = html.createElement("script")
  main.textContent = program.replace(/<\/script/gi, "<\\/script")
  html.body.append(main)
  return "<!doctype html>\n" + html.documentElement.outerHTML
}
