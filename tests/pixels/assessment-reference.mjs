// Independent report expectations from the original players.
// No simulation, search or game checks run here.

/** The 95% range of a rate, after Wilson. */
export function range(wins, runs) {
  const z = 1.96, rate = wins / runs, scale = 1 + z * z / runs
  const middle = (rate + z * z / (2 * runs)) / scale, half = z * Math.sqrt(rate * (1 - rate) / runs + z * z / (4 * runs * runs)) / scale
  return [Math.max(0, middle - half), Math.min(1, middle + half)]
}
const plural = (n, one, many = one + "s") => `${n.toLocaleString("en")} ${n === 1 ? one : many}`

export function checkText({ game, passed, checks, ms }) {
  const broken = checks.filter(({ status }) => status === "broken").length
  const lines = [passed ? `${game}: not found broken. That does not mean it is good.` : `${game}: BROKEN. ${plural(broken, "check")} found a problem.`, ""]
  for (const { title, status, findings, tried, notes, unchecked } of checks) {
    lines.push(`${status === "broken" ? "BROKEN" : status === "clear" ? "ok" : "not checked"} · ${title}`)
    for (const { problem, sure, commands, more } of findings) lines.push(`  ! ${problem}${more ? ` ${plural(more, "other run")} did the same.` : ""}`, `    How sure: ${sure}.`, ...commands.map(command => `    ${command}`))
    for (const text of [...tried, ...notes]) lines.push(`  ${text}`)
    for (const text of unchecked) lines.push(`  Not checked: ${text}`)
  }
  return [...lines, "", `${(ms / 1000).toFixed(1)} s`].join("\n")
}
