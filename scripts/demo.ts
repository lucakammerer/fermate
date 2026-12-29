/** Fills a folder with the sample data and some weeks of reviews: pnpm demo [folder] [--from demo-vault] [--reset] */
import { cpSync, existsSync, readdirSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { Vault, addDemoHistory } from "../packages/core/src/node/index"

const { values, positionals } = parseArgs({ allowPositionals: true, options: { from: { type: "string", default: "demo/de" }, reset: { type: "boolean" } } })
const target = resolve(positionals[0] ?? ".run/demo-vault")
if (values.reset) rmSync(target, { recursive: true, force: true })
if (existsSync(target) && readdirSync(target).length) throw new Error(`${target} is not empty`)
cpSync(resolve(import.meta.dirname, "..", values.from), target, { recursive: true, filter: (path) => !path.includes(".fermate") })

const vault = await Vault.open(target)
const reviews = await addDemoHistory(vault)
console.log(`Demo vault at ${target}: ${vault.cards().length} cards, ${reviews} reviews`)
await vault.close()
