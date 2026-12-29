// Writes random programs that log everything they do. Every one ends, and none reads a name before its declaration,
// which the bundler does not promise to keep an error.
export function programs(seed, count) {
  const next = () => (seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0, (seed ^ seed >>> 13) >>> 0)
  const below = n => next() % n, pick = list => list[below(list.length)]
  let scope, used, depth, inLoop, labels, left
  const names = "abcdefgh".split("")
  const known = kind => scope.filter(x => kind === "any" || x.kind !== "const").map(x => x.name)
  const constant = () => pick(["0", "1", "2", "7", "-3", "1.5", "true", "false", "null", "undefined", '""', '"x"', "'y'", "NaN", "-0", "0x10", "1000", "`t`"])
  const own = () => { const list = known("any"); return list.length ? use(pick(list)) : constant() }
  const use = name => { for (const set of used) set.add(name); return name }
  function value(d = below(4)) {
    if (d <= 0) return pick([constant, own, own])()
    const v = () => value(d - 1 - below(2))
    return pick([
      () => `${group(v())} ${pick(["+", "-", "*", "/", "%", "<", ">", "<=", ">=", "==", "!=", "===", "!==", "&", "|", "^", "<<", ">>", ">>>"])} ${group(v())}`,
      () => `${group(v())} ${pick(["&&", "||"])} ${group(v())}`, () => `(${v()}) ?? (${v()})`, () => `(${v()}, ${v()})`, () => `(${group(v())}) ** ${group(v())}`,
      () => `${group(v())} ? ${single(v())} : ${single(v())}`, () => `!${group(v())}`, () => `!!${group(v())}`, () => `${pick(["-", "+", "~", "typeof ", "void "])}${group(v())}`,
      () => `did(${single(v())})`, () => `did(${single(v())})`, () => "`" + pick(["", "a", "$", "\\`"]) + "${" + v() + "}" + pick(["", "b", "{"]) + "`",
      () => `[${single(v())}, ${single(v())}]`, () => `[${single(v())}].length`, () => `({ p: ${single(v())} }).p`, () => `(${v()})?.q`, () => `(() => ${single(v())})()`,
      () => { const list = known("let"); return list.length ? `(${use(pick(list))} ${pick(["=", "+=", "??=", "&&=", "||=", "-="])} ${single(v())})` : v() },
      () => { const list = known("let"); return list.length ? (name => pick([`${name}++`, `--${name}`, `+ ++${name}`, `- -${name}`]))(use(pick(list))) : v() },
      () => `(function (${pick(names)}) { return ${v()} })(${single(v())})`, () => `new Array(${single(v())}, 1).length`
    ])()
  }
  // Half of all parentheses say nothing, and the rest are needed.
  const group = text => /^[\w"'.]+$/.test(text) && below(2) ? text : `(${text})`
  const single = text => `(${text})`
  function inside(make) {
    const held = scope
    scope = scope.map(x => ({ ...x, here: false }))
    used.push(new Set())
    const text = make()
    used.pop()
    scope = held
    return text
  }
  const block = () => inside(() => `{ ${statements(below(4))} }`)
  const body = () => below(2) ? block() : below(8) ? inside(() => plain()) : ";"
  const plain = () => pick([() => value() + ";", () => value() + ";", () => value() + ";", choice, choice, leave, loop])()
  const choice = () => `if (${value()}) ${body()}${below(2) ? ` else ${body()}` : ""}`
  const leave = () => pick([
    () => `return ${value()};`, () => "return;", () => `throw ${value()};`,
    () => inLoop ? pick(["break;", "continue;"]) : "did(9);", () => labels.length ? `break ${pick(labels)};` : "did(8);"
  ])()
  function loop() {
    if (depth > 2) return "did(7);"
    depth++
    const held = inLoop, counter = `i${depth}`
    inLoop = true
    const text = pick([
      () => `for (let ${counter} = 0; ${counter} < 3; ${counter}++) ${body()}`, () => `for (const ${counter} of [1, 2]) ${body()}`, () => `for (const ${counter} in { x: 1, y: 2 }) ${body()}`,
      () => `{ let ${counter} = 0; while (${counter}++ < 3) ${body()} }`, () => `{ let ${counter} = 0; do ${body()} while (${counter}++ < 2) }`,
      () => `{ let ${counter} = 0; for (;;) { if (${counter}++ > 2) break; ${inside(() => statements(below(3)))} } }`
    ])()
    inLoop = held
    depth--
    return text
  }
  function declaration() {
    const kind = pick(["let", "const", "const", "var"])
    const free = names.filter(n => !used.at(-1).has(n) && !scope.some(x => x.name === n && (x.here || kind === "var")))
    if (!free.length) return "did(6);"
    const name = pick(free), first = kind === "let" && !below(3) ? "" : ` = ${value()}`, text = `${kind} ${name}${first};`
    if (used.at(-1).has(name)) return "did(5);"
    scope = [...scope.filter(x => x.name !== name), { name, kind, here: true }]
    return text
  }
  function statement() {
    // Without an end to it, a few programs would take millions of letters.
    if (--left < 0) return "did(4);"
    return pick([
      declaration, declaration, () => value() + ";", () => value() + ";", choice, choice, choice, leave, loop, block,
      () => `try ${block()} catch ${below(3) ? inside(() => { scope.push({ name: "z", kind: "let", here: true }); return "(z) " + block() }) : block()}${below(2) ? ` finally ${block()}` : ""}`,
      () => { const held = inLoop; inLoop = false; const text = `switch (${value()}) { ${inside(() => [0, 1, 2].map(n => `case ${pick([constant(), n])}: ${plain()} ${below(2) ? "break;" : ""}`).join(" "))} ${below(2) ? `default: ${plain()}` : ""} }`; inLoop = held; return text.replace(/continue;/g, "did(5);") },
      () => { const label = "l" + labels.length; labels.push(label); const text = `${label}: ${block()}`; labels.pop(); return text }
    ])()
  }
  const statements = n => Array.from({ length: n }, statement).join("\n")
  return Array.from({ length: count }, () => {
    scope = []; used = [new Set()]; depth = 0; inLoop = false; labels = []; left = 60
    return statements(2 + below(6))
  })
}
