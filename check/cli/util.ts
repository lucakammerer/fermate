/** A small seeded generator, so that every example can be made again. */
export function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1
  const next = () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 4294967296
  }
  for (let i = 0; i < 5; i++) next()
  return {
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)],
    chance: (p: number) => next() < p,
  }
}
export type Rng = ReturnType<typeof rng>

/** Collects examples by kind and prints the number and the shortest ones. */
export class Tally {
  private kinds = new Map<string, { n: number; examples: string[] }>()
  add(kind: string, example?: unknown) {
    const k = this.kinds.get(kind) ?? { n: 0, examples: [] }
    this.kinds.set(kind, k)
    k.n++
    if (example === undefined) return
    const text = typeof example === "string" ? example : JSON.stringify(example)
    k.examples.push(text)
    k.examples.sort((a, b) => a.length - b.length)
    k.examples.length = Math.min(k.examples.length, 6)
  }
  print(title: string) {
    const out = [`##### ${title}`]
    for (const [kind, { n, examples }] of [...this.kinds].sort()) {
      out.push(`${kind}: ${n}`)
      for (const e of examples) out.push(`      ${e.slice(0, 1500)}`)
    }
    console.log(out.join("\n"))
  }
}
