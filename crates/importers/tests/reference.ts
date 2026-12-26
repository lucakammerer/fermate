import { isDeepStrictEqual } from "node:util"
import { IMPORTERS, readSource } from "../../../packages/importers/src/index"

const differences: unknown[] = []

function compare(line: string) {
  const [kind, path, into, rust] = JSON.parse(line)
  const plan = IMPORTERS[kind](readSource(path), into ?? undefined)
  const files = plan.files.map((f) => [f.path.toWellFormed(), Buffer.from(f.content as string).toString("latin1")])
  const reference = JSON.parse(JSON.stringify({ files, warnings: plan.warnings }))
  if (differences.length < 10 && !isDeepStrictEqual(reference, rust)) differences.push({ kind, path, into, reference, rust })
}

// node:readline also splits at U+2028, which JSON strings may contain unescaped.
let rest = ""
for await (const chunk of process.stdin.setEncoding("utf8")) {
  const lines = (rest + chunk).split("\n")
  rest = lines.pop()!
  lines.forEach(compare)
}
process.stdout.write(JSON.stringify(differences))
