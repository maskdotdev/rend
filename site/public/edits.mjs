// One definition feeds the guided builds and the editor. A public preset
// must match both complete source files before we use a prebuilt module.
export const projects = {
  foxfire: {
    file: "trail.blood",
    locate: "const GRAVITY",
    options: [
      ["Lower gravity", "rules", "const GRAVITY: i32 = 7", "const GRAVITY: i32 = 5"],
      ["Blue scarf", "scene", "0xe22818ff", "0x0879faff"],
    ],
  },
  driftline: {
    file: "road.blood",
    locate: "const START_SPEED",
    options: [
      ["Faster start", "rules", "const START_SPEED: u32 = 160", "const START_SPEED: u32 = 238"],
      ["Gold lights", "scene", "0x36cffff0", "0xff8c19ff"],
    ],
  },
}
export function variant(name, source, mask) {
  const files = { ...source }
  for (const [index, [, key, before, after]] of projects[name].options.entries()) {
    if (!(mask & (1 << index))) continue
    if (files[key].split(before).length !== 2) throw Error("The source no longer matches this preset.")
    files[key] = files[key].replace(before, after)
  }
  return files
}
export function match(name, stock, files) {
  for (let mask = 0; mask < 4; mask++) {
    const sample = variant(name, stock, mask)
    if (sample.rules === files.rules && sample.scene === files.scene) return mask
  }
  return -1
}
