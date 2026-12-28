// Run the real launcher. A failed goal or a planted game fault still produces
// a complete report. Command or build failures have no report.
import { spawnSync } from "node:child_process"
import { called } from "../../tools/export/project.mjs"
import assert from "node:assert/strict"

export function assess(command, project, args = []) {
  const { status, stdout, stderr, error } = spawnSync("./rend", [command, project.home, ...args, "--json"],
    { encoding: "utf8", maxBuffer: 16 << 20 })
  if (error) throw error
  if (!stdout) throw Error(stderr.trim() || command + " stopped")
  const report = JSON.parse(stdout)
  assert.equal(report.game, command === "check" ? called(project) : project.name)
  assert.equal(status, (command === "tune" ? report.status === "unmet" : !report.passed) ? 1 : 0, stderr)
  return report
}
