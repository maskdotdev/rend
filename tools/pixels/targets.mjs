// Where a session export can go and which player carries it there. This reads validated settings and builds nothing,
// so ./rend export and ./rend games GAME give the same answer.

/** Every target of ./rend export with its architectures. */
export const targets = {
  web: ["wasm32"], online: ["wasm32"], macos: ["arm64", "x64"], linux: ["arm64", "x64"], windows: ["x64", "arm64"],
  android: ["arm64"], "ios-simulator": ["arm64"], ios: ["arm64"],
}

/** Returns "session" for a page or the native Mac app and "portable" for SDL. Throws the reason why the game cannot go there. */
export function playerFor(project, { name, arch }, choice) {
  if (name === "online" && !project.typed) {
    throw Error("The online target needs a game with a typed world. Use --target web for this one.")
  }
  if (name === "web" || name === "online") return "session"
  if (project.pictures) throw Error("SDL and Mac players cannot load pictures during play yet. Use --target web or online.")
  if (project.typing) throw Error("SDL and Mac players have no text fields yet. Use --target web or online.")
  if (name !== "macos" || arch !== "arm64" || choice === "portable" || choice === "sdl") return "portable"
  if (project.messages?.queue) throw Error("The native Mac player cannot run games with messages yet. Use --player portable or --target web.")
  return "session"
}

/** The answer for every target, as data. */
export const deliveries = project => Object.entries(targets).flatMap(([target, archs]) => archs.map(arch => {
  try { return { target, arch, player: playerFor(project, { name: target, arch }) } }
  catch ({ message }) { return { target, arch, refused: message } }
}))
