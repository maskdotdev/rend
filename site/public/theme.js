// Run before styles so the saved illustration appears on the first paint.
;(() => {
  let mode
  try {
    mode = localStorage.getItem("rend-theme")
  } catch {}
  document.documentElement.dataset.theme = ["light", "dark"].includes(mode)
    ? mode
    : matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light"
})()
