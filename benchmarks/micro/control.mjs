// Recheck the windowed light control using the same strict limits and sample checks as check-light.
// This is a test of the control, not a certificate for either experimental app.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { verifyLightProof } from "../../tools/export/light-proof.mjs"

function check(folder) {
  const read = name => JSON.parse(readFileSync(join(folder, name), "utf8"))
  const { memory, player } = read("light-receipt.json")
  if (player !== "light") throw Error("The reference must be a light player")
  const { playtests } = read("report.json")
  const trials = [1, 2, 3].map(i => read(`light-${i}.json`))
  const reference = verifyLightProof(memory, playtests.runs.light[0], trials)
  console.log(`Light reference passed. Highest active ${reference.activeBytes}, peak ${reference.peakBytes} bytes.`)
}

try {
  check(process.argv[2])
} catch (error) {
  console.error(`Light reference failed. ${error.message}`)
  process.exitCode = 1
}
