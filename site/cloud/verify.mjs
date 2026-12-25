import { setTimeout as delay } from "node:timers/promises"

// An edge can return the new release marker before another connection serves
// the new files. Recheck only failed URLs, without changing the requested URL
// or accepting anything other than the original byte and header checks.
export async function verifyFiles(names, verify, retries = []) {
  let pending = [...names]
  for (let round = 0; ; round++) {
    const failed = new Map()
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (pending.length) {
          const name = pending.shift()
          try {
            await verify(name)
          } catch (error) {
            failed.set(name, error)
          }
        }
      }),
    )
    if (!failed.size) return
    if (round === retries.length) {
      const details = [...failed]
        .slice(0, 12)
        .map(([name, error]) => "/" + name + " " + (error.cause?.code || error.message).slice(0, 180))
      throw Error(failed.size + " file checks failed\n" + details.join("\n"))
    }
    pending = [...failed.keys()]
    console.log("Rechecking", pending.length, "files in", retries[round], "ms")
    await delay(retries[round])
  }
}
