import { isDeepStrictEqual } from "node:util"
import * as core from "../../../packages/core/src/index"

/** The random ids are compared as the temporary ids they stand for. */
function assignIds(path: string, source: string, tempIds: string[]): string {
  const assigned = core.assignIds(path, source, tempIds)
  return [...assigned.ids].reduce((s, [tempId, id]) => s.replace(`^${id}`, `^${tempId}`), assigned.source)
}

const functions = { ...core, assignIds } as unknown as Record<string, (...args: unknown[]) => unknown>
const differences: unknown[] = []

function compare(line: string) {
  const [name, args, rust] = JSON.parse(line)
  const reference = JSON.parse(JSON.stringify(functions[name](...args)))
  if (differences.length < 10 && !isDeepStrictEqual(reference, rust)) differences.push({ function: name, args, reference, rust })
}

// node:readline also splits at U+2028, which JSON strings may contain unescaped.
let rest = ""
for await (const chunk of process.stdin.setEncoding("utf8")) {
  const lines = (rest + chunk).split("\n")
  rest = lines.pop()!
  lines.forEach(compare)
}
process.stdout.write(JSON.stringify(differences))
