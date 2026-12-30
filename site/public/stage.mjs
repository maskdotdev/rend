const paintings = new Map()
// CSS and the theme transition all use the same image resource.
export function loadPainting(theme) {
  const url = theme === "dark" ? "/art/night.webp" : "/art/day.webp"
  if (!paintings.has(url)) {
    const image = new Image()
    image.src = url
    paintings.set(
      url,
      image.decode().then(
        () => image,
        (error) => {
          paintings.delete(url)
          throw error
        },
      ),
    )
  }
  return paintings.get(url)
}
