// Turns keys, fingers and on-screen buttons into one mask of held buttons for a Blood game.
// The masks match engine/src/buttons.blood. The game sees each change as it happens, so a tap
// shorter than a frame still arrives as a press and a release.

export const [LEFT, RIGHT, ACTION, ALTERNATE] = [1, 2, 4, 8];

/**
 * `keys` maps KeyboardEvent.code to a button. `change(mask)` runs for every new mask.
 * Each source holds at most one button. Two sources can hold the same one, for example two thumbs
 * taking turns: the second press sends a release first, so the game never misses it.
 */
export function createButtons({ keys, change }) {
  const sources = new Map();
  let mask = 0;
  const union = () => [...sources.values()].reduce((all, button) => all | button, 0);
  function send(next) {
    if (next === mask) return;
    mask = next;
    change(mask);
  }
  function down(source, button) {
    if (!button) return;
    sources.delete(source);
    const others = union();
    if (mask & button) send(others & ~button);
    sources.set(source, button);
    send(others | button);
  }
  function up(source) {
    if (sources.delete(source)) send(union());
  }
  return {
    down,
    up,
    get mask() {
      return mask;
    },
    /** Lets go of everything, on blur, pause or rewind. `quiet` when the game was already told. */
    clear(quiet = false) {
      sources.clear();
      if (quiet) mask = 0;
      else send(0);
    },
    /** True when the key belongs to the game. Ignores the key repeats of a held key. */
    keydown(event) {
      const button = keys[event.code];
      if (!button) return false;
      event.preventDefault();
      if (!event.repeat) down(event.code, button);
      return true;
    },
    keyup(event) {
      up(event.code);
    },
    /**
     * Holds a button while a finger or the mouse stays down on `element`. `choose(event)` returns
     * the button, or 0 to leave the press to the page.
     */
    touch(element, choose) {
      element.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        const button = choose(event);
        if (!button) return;
        event.preventDefault();
        // Synthetic pointers cannot be captured. They still send their own pointerup.
        try {
          element.setPointerCapture(event.pointerId);
        } catch {}
        down("pointer" + event.pointerId, button);
      });
      for (const end of ["pointerup", "pointercancel", "lostpointercapture"])
        element.addEventListener(end, (event) => up("pointer" + event.pointerId));
      // A click without a pointer comes from the keyboard or an assistive tool. It counts as a tap.
      element.addEventListener("click", (event) => {
        const button = event.detail === 0 && choose(event);
        if (!button) return;
        down("click", button);
        up("click");
      });
      // A long press must not open the copy menu over the game.
      element.addEventListener("contextmenu", (event) => event.preventDefault());
    },
  };
}
