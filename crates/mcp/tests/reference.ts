import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Vault } from "../../../packages/core/src/node/vault"
import { createMcpServer } from "../../../packages/mcp/src/index"

type Message = { id?: number; method: string; params?: Record<string, unknown> }
type Transport = Parameters<ReturnType<typeof createMcpServer>["connect"]>[0]

const [zone, rustDir, dir] = process.argv.slice(2)
process.env.TZ = zone

/** The same names for the ids that each vault drew itself. */
function named() {
  const ids = new Map<string, string>()
  return (text: string) => text.replace(/\bg-[0-9a-z]{6}\b/g, (id) => ids.get(id) ?? ids.set(id, `g-${ids.size}`).get(id)!)
}

/** Each rule of zod gives a line. Their order is that of the properties, which Rust sorts by name. */
const problems = (text: string) => {
  const [, start, lines] = /^(MCP error -32602: Input validation error: Invalid arguments for tool \w+: )([^]*)$/.exec(text) ?? []
  return start ? start + lines.split("\n").sort().join("\n") : text
}

function comparable(answer: string | null, name: (text: string) => string) {
  if (answer === null) return null
  const message = JSON.parse(answer)
  const text = message.result?.content?.[0]
  if (text) text.text = name(problems(text.text))
  return message
}

function files(dir: string) {
  const name = named()
  const review = (line: string) => line && JSON.stringify({ ...JSON.parse(line), id: undefined }, ["key", "rating", "ts", "src"])
  const paths = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort()
  return paths
    .filter((path) => !/^\.fermate\/(index|turn|lock)\.db/.test(path))
    .map((path) => {
      const text = readFileSync(join(dir, path), "utf8")
      return [path, name(path.endsWith(".jsonl") ? text.split("\n").map(review).join("\n") : text)]
    })
}

let now = 0
const vault = await Vault.open(dir, { now: () => new Date(now) })
let answered: (answer: string) => void
const transport: Transport = { start: async () => {}, close: async () => {}, send: async (message) => answered(JSON.stringify(message)) }
await createMcpServer(vault).connect(transport)
const ask = (message: Message) =>
  new Promise<string | null>((resolve) => {
    answered = resolve
    transport.onmessage!({ jsonrpc: "2.0", ...message } as never)
    if (message.id === undefined) resolve(null)
  })

const differences: unknown[] = []
const compare = (what: unknown, reference: unknown, rust: unknown) => {
  if (!isDeepStrictEqual(reference, rust)) differences.push({ what, reference, rust })
}
const nameReference = named()
const nameRust = named()
let calls = ""
for await (const chunk of process.stdin.setEncoding("utf8")) calls += chunk
for (const line of calls.split("\n").filter(Boolean)) {
  const [message, time, rust] = JSON.parse(line)
  now = time
  compare(message, comparable(await ask(message), nameReference), comparable(rust, nameRust))
}
await vault.close()
compare("files", files(dir), files(rustDir))
process.stdout.write(JSON.stringify(differences.slice(0, 10)))
