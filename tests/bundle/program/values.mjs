order.push("values")
export let counter = 1
export function raise() { counter++ }
const renamed = "renamed"
export { renamed, renamed as "a text" }
export default { value: "plain" }
