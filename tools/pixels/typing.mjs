export function typingSettings(project, game, record, whole, fail) {
  if (!game.typed) fail("needs a typed world for typing")
  const { fields, bytes } = record(project.typing, "typing setting", ["fields", "bytes"])
  whole(fields, "typing.fields", 1, 64)
  whole(bytes, "typing.bytes", 1, 4096)
  return { fields, bytes, kind: 3, words: 3 + Math.ceil(bytes / 4) }
}

// As in rend.play.valid_line, the last word is padded with zeroes. A field that gets the focus sends no text.
export function typedMessage({ typing }, edit) {
  if (!typing) throw Error("Add typing to export.json before sending typed text.")
  const { field, state = "editing", text = state === "focused" ? "" : undefined } = edit ?? {}
  const code = ["editing", "finished", "left", "focused"].indexOf(state)
  if (!Number.isInteger(field) || field < 1 || field > 0xffffffff || typeof text !== "string" ||
      !text.isWellFormed() || /[\r\n]/.test(text) || code < 0 || code === 3 && text ||
      Object.keys(edit).some(key => !["field", "text", "state"].includes(key))) {
    throw Error("Give typed a positive field id, a single line of text and a state of editing, finished or left. With focused leave out the text.")
  }
  const data = new TextEncoder().encode(text)
  if (data.length > typing.bytes) throw Error(`Give typed at most ${typing.bytes} UTF-8 bytes.`)
  const message = new Uint32Array(5 + Math.ceil(data.length / 4))
  message.set([typing.kind, message.length - 2, field, code, data.length])
  new Uint8Array(message.buffer, 20).set(data)
  return message
}
