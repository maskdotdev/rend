import { fileURLToPath } from "node:url"

export const assets = fileURLToPath(new URL("./assets", import.meta.url))
export const murals = ["cover", "threshold", "garden", "forge", "moon", "void"]
export const sheets = [
  { name: "hero", kind: "knight", columns: 4, count: 12, top: [0, 360, 710], bottom: [360, 710, 1086], w: 100, h: 86, scale: 0.29 },
  { name: "bestiary", kind: "skitter", columns: 4, count: 4, top: [0], bottom: [320], w: 64, h: 44, scale: 0.215 },
  { name: "bestiary", kind: "moth", columns: 4, count: 4, top: [320], bottom: [615], w: 50, h: 44, scale: 0.18 },
  { name: "bestiary", kind: "sentinel", columns: 4, count: 4, top: [615], bottom: [1086], w: 88, h: 86, scale: 0.246 },
  { name: "lord", kind: "lord", columns: 2, count: 4, top: [0, 558], bottom: [558, 1247], w: 176, h: 154, scale: 0.272 },
  { name: "icons", kind: "symbols", columns: 4, count: 16, top: [0, 313, 620, 928], bottom: [313, 620, 928, 1254], w: 56, h: 56 },
]
