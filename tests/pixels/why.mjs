// Why a page changed its detail, read from the private words of the plan in
// platform/stream/src/residency.blood. Only tests use this. No game ships it.
const COST = [85,21,5,1]
export const PLAN = 160

/** The bytes of a texture and of every level that it holds. */
export function textureBytes(area, base, blocks) {
  const texels = area & 0x1ffffff, bytes = blocks && area & 0x40000000 ? texels : texels*4
  return bytes/64*COST[base]
}

/** What the plan counts apart: shown levels, old textures during a swap and textures without a place. */
export function account(plan) {
  return { budget:plan[6], resident:plan[7], overlap:plan[137], spares:plan[135], limit:plan[1]*2**20 }
}

/** One line for each place whose picture or detail the last call changed. */
export function why(before, plan) {
  const lines = [], pressure = plan[3] !== 0, blocks = plan[4] !== 0
  let demand = false
  for (let i=0; i<plan[0]; i++) if (before[11+4*i] !== plan[8+4*i]) demand = true
  for (let place=0; place<plan[0]; place++) {
    const at = 8+4*place, file = plan[at], area = plan[at+1], base = plan[at+2]
    if (!file) continue
    const say = (from, reason) => lines.push({ place, file, from, to:base, reason, bytes:textureBytes(area,base,blocks) })
    let from = before[at+2]
    if (before[at+3] !== file) {
      const spare = [0,1,2,3,4].find(n => n < plan[134] && plan[143+4*n] === 2+place)
      if (spare === undefined) { say(null,plan[138] >> 16+place & 1 ? "running past" : "new page"); continue }
      from = plan[142+4*spare]
      if (from === base) { say(from,"kept texture"); continue }
    }
    if (from === base) continue
    if (base > from) say(from,pressure ? "memory pressure" : demand ? "another page needs the room" : "smaller display or budget")
    else say(from,before[133] & 1 && !pressure ? "pressure ended" : before[138] >> 16+place & 1 ? "stopped running" : demand ? "moved here" : "stayed long enough")
  }
  return lines
}

/** A presenter without a graphics card. It keeps textures as the real ones do and counts what it had to load. */
export class Host {
  constructor(api) {
    const at = api.blood_alloc(4*PLAN,16)
    this.run = () => api.rend_residency(at,PLAN)
    this.plan = new Uint32Array(api.memory.buffer,at,PLAN)
    this.plan.fill(0)
    Object.assign(this,{ now:1000, spares:[], loads:0, moved:0, log:[], set:{ limit:64, screen:1920*1080, pressure:0, blocks:1, hint:0 }, areas:() => 0xc0400000, files:[] })
  }
  /** Changes demand or signals at once. */
  go(files, change = {}) {
    Object.assign(this.set,change)
    const { plan, set, areas } = this
    files.forEach((file,i) => {
      const old = this.files[i]
      if (old && old !== file) this.spares.unshift({ file:old, base:plan[10+4*i] })
    })
    this.spares.splice(5)
    this.files = [...files]
    plan.set([files.length,set.limit,set.screen,set.pressure,set.blocks,set.hint])
    files.forEach((file,i) => plan.set([file,file ? areas(file) : 0],8+4*i))
    plan[128] = this.now
    plan[134] = this.spares.length
    this.spares.forEach(({ file, base },i) => plan.set([file,areas(file),base],140+4*i))
    const before = plan.slice()
    this.guess = this.run()
    this.due = plan[129] ? this.now+plan[129] : Infinity
    this.spares = this.spares.filter((_,i) => plan[143+4*i] === 1)
    const lines = why(before,plan)
    for (const line of lines) if (line.reason !== "kept texture") { this.loads++; this.moved += line.bytes }
    this.log.push(...lines.map(line => ({ at:this.now, ...line })))
    return lines
  }
  /** Lets time pass and answers every wish of the plan to be asked again. */
  wait(ms) {
    const end = this.now+ms, seen = this.log.length
    while (this.due <= end) { this.now = this.due; this.go(this.files) }
    this.now = end
    return this.log.slice(seen)
  }
  get bases() { return this.files.map((file,i) => file ? this.plan[10+4*i] : null) }
}
