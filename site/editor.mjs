import { basicSetup } from "codemirror"
import { EditorView, keymap } from "@codemirror/view"
import { Compartment, EditorState } from "@codemirror/state"
import { StreamLanguage } from "@codemirror/language"
import { oneDark } from "@codemirror/theme-one-dark"
import { zipSync, strToU8 } from "fflate"
const blood = StreamLanguage.define({
  token(s) {
    if (s.eatSpace()) return null
    if (s.match("//")) {
      s.skipToEnd()
      return "comment"
    }
    if (s.match(/^(?:namespace|pub|priv|let|const|for|if|else|in|fn|mut|return|while|true|false)\b/))
      return "keyword"
    if (s.match(/^(?:u32|i32|u64|i64|bool)\b/)) return "typeName"
    if (s.match(/^(?:0x[\da-fA-F]+|\d+(?:[iu]\d+)?)/)) return "number"
    if (s.match(/^[A-Z][A-Z_0-9]*/)) return "constant"
    if (s.match(/^\w+/)) return s.peek() === "(" ? "variableName.function" : "variableName"
    s.next()
    return null
  },
})
export function sourceEditor(
  parent,
  initial,
  changed,
  build,
  file = "src/quiver.blood",
  focus = "const GOAL",
) {
  const states = new Map()
  const theme = new Compartment()
  const light = []
  const palette = () => (document.documentElement.dataset.theme === "dark" ? oneDark : light)
  function themed(state) {
    return theme.get(state) === palette()
      ? state
      : state.update({ effects: theme.reconfigure(palette()) }).state
  }
  let current
  function open(name, text, locate) {
    if (current) states.set(current, view.state)
    current = name
    const state =
      (text === undefined && states.get(name)) ||
      EditorState.create({
        doc: text,
        extensions: [
          basicSetup,
          EditorView.lineWrapping,
          theme.of(palette()),
          blood,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) changed(name, u.state.doc.toString())
          }),
          keymap.of([
            {
              key: "Mod-Enter",
              run() {
                build()
                return true
              },
            },
          ]),
        ],
      })
    view.setState(themed(state))
    if (locate) {
      const pos = state.doc.toString().indexOf(locate)
      if (pos >= 0)
        requestAnimationFrame(() => {
          if (current === name) view.scrollDOM.scrollTop = view.lineBlockAt(pos).top
        })
    }
  }
  const view = new EditorView({ parent })
  open(file, initial, focus)
  new MutationObserver(() => {
    if (theme.get(view.state) !== palette()) view.dispatch({ effects: theme.reconfigure(palette()) })
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
  return {
    open,
    view,
    reset() {
      states.clear()
      current = null
    },
  }
}
export function archive(files, folder = "quiver") {
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, value]) => [
        folder + "/" + name,
        typeof value === "string" ? strToU8(value) : value,
      ]),
    ),
  )
}
