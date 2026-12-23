import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export function web(game, version, output, run, entry = "platform/export/boot.mjs") {
  const { title, id, arcade, sprites, material, files, bundle } = game
  const script = join(bundle, "browser.js")
  run("bun", ["--no-env-file", "build", entry, "--target=browser", "--format=iife",
    "--minify", "--outfile", script])
  const code = readFileSync(script, "utf8").replace(/<\/script/gi, "<\\/script")
  const favicon = join(game.home, "assets/favicon.png")
  const icon = readFileSync(existsSync(favicon) ? favicon : join(bundle, "icon.png"), "base64")
  const config = JSON.stringify({ id, version, arcade, sprites, material })
  const data = Object.fromEntries(Object.entries(files).map(([key, bytes]) => [key, bytes.toString("base64")]))
  writeFileSync(output, `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; connect-src blob:; img-src data: blob:">
<title>${title}</title>
<link rel="icon" href="data:image/png;base64,${icon}">
<style>
  body{margin:0;background:#0c1020;color:#fff;overflow:hidden;overscroll-behavior:none}
  canvas{position:fixed;inset:0;width:100%;height:100%;touch-action:none;user-select:none;-webkit-user-select:none}
  #status{position:fixed;inset:0;align-content:center;padding:3vw;white-space:pre-wrap;text-align:center;font:600 18px/1.6 system-ui}
</style>
<canvas tabindex="0" aria-label="${title}"></canvas>
<div id="status" role="status">Opening ${title}…</div>
<script id="game" type="application/json">${config}</script>
<script id="cartridge" type="application/json">${JSON.stringify(data)}</script>
<script>${code}</script>
</html>
`)
}
