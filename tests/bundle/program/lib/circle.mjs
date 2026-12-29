import { even } from "../circle.mjs"
export function odd(n) { return n === 0 ? false : even(n - 1) }
