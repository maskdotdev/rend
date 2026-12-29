// Opens `./rend line` for a test as a person does, and reads the address that it prints.
import { spawn } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"

const rend = fileURLToPath(new URL("../../rend", import.meta.url))

export async function line(server, options = {}) {
  const child = spawn(rend, ["line", server, ...Object.entries(options).flatMap(([name, value]) => [`--${name}`, String(value)])], { stdio: ["ignore", "pipe", "inherit"] })
  const close = () => { process.off("exit", close); child.kill() }
  process.on("exit", close)
  const [said] = await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw Error(`./rend line ended with ${code}`) })])
  return { said: String(said), address: /^\S+(?=\/ leads to )/.exec(said)[0], close }
}
