export const publicFiles = [
  "agents.mjs",
  "arcade.mjs",
  "atmosphere.mjs",
  "base.css",
  "build.mjs",
  "campaign.mjs",
  "common.mjs",
  "create.css",
  "create.mjs",
  "day.webp",
  "edition.css",
  "edits.mjs",
  "emberfall.webp",
  "engine.css",
  "export.mjs",
  "field.html",
  "field.mjs",
  "fight.mjs",
  "games.css",
  "games.mjs",
  "guide.mjs",
  "index.html",
  "lab.mjs",
  "measure.mjs",
  "mission.mjs",
  "night.webp",
  "offline.mjs",
  "old-links.mjs",
  "play.css",
  "play.html",
  "play.mjs",
  "player.css",
  "preview.mjs",
  "riftfall-pad.mjs",
  "riftfall-poster.webp",
  "showcase.css",
  "site.css",
  "site.mjs",
  "stage.mjs",
  "studio.mjs",
  "theme.js",
]
export function replaceOnce(text, pattern, replacement) {
  const found =
    typeof pattern === "string"
      ? text.split(pattern).length - 1
      : Array.from(text.matchAll(new RegExp(pattern.source, "g"))).length
  if (found !== 1) throw Error("Check this site release target (" + found + " matches): " + pattern)
  return text.replace(pattern, () => replacement)
}
