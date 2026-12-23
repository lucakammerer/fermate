import { isDeepStrictEqual } from "node:util"
import * as core from "../../../packages/core/src/index"

const functions = core as unknown as Record<string, (...args: unknown[]) => unknown>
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
