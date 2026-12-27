// Keep fractions separately for scrolling and pinching. Only whole stage pixels reach the game.
const KIND = 5
const bound = value => Math.max(-32767, Math.min(32767, value))

export function trackWheel() {
  const turns = Array.from({ length: 2 }, () => ({ place: 0, across: 0, down: 0 }))
  const data = new Uint32Array(6)
  data[0] = KIND
  return {
    busy: false,
    reset() {
      for (const turn of turns) turn.across = turn.down = 0
      this.busy = false
    },
    move(event, stage) {
      const point = stage.locate(event)
      if (!point.inside) return
      event.preventDefault()
      const mode = event.deltaMode, unit = mode === 1 ? 16 : 1
      const turn = turns[event.ctrlKey ? 1 : 0]
      turn.place = point.x | point.y << 12 | event.ctrlKey << 24
      turn.across += event.deltaX * (mode === 2 ? stage.width : unit / point.scaleX)
      turn.down += event.deltaY * (mode === 2 ? stage.height : unit / point.scaleY)
      this.busy = true
    },
    queue(messages) {
      if (!this.busy) return
      this.busy = false
      let n = 2
      for (let i = 0; i < turns.length; i++) {
        const turn = turns[i]
        const x = Math.trunc(turn.across), y = Math.trunc(turn.down)
        if (!x && !y) continue
        turn.across -= x
        turn.down -= y
        data[n++] = turn.place
        data[n++] = (bound(x) & 65535) | bound(y) << 16
      }
      if (n === 2) return
      data[1] = n - 2
      messages.add(data, n)
    },
  }
}
