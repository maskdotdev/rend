import { odd } from "./lib/circle.mjs"
export const even = n => n === 0 ? true : odd(n - 1)
