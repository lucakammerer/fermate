/** Names that differ only in case or Unicode form. node names.mjs <tree> */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { allFiles, core, say, serve, sleep, stop, vaultWith } from "./common.mjs"

const [tree, kind = "ts"] = process.argv.slice(2)
const label = basename(resolve(tree))
const { Vault, applyPlan, saveAttachment } = await core(tree)
const probe = vaultWith({ "a.md": "", "\u00e9.md": "" })
const [isFolded, isUnicode] = [existsSync(join(probe, "A.md")), existsSync(join(probe, "e\u0301.md"))]
say(`${label} ${process.platform}: case does not matter ${isFolded}, Unicode form does not matter ${isUnicode}`)
let failed = 0

/** The calls of a vault, sent to the Rust server. */
class Remote {
  static async open(dir) {
    const r = new Remote()
    r.s = await serve("rust", tree, dir)
    await r.look()
    return r
  }
  async ask(...a) {
    const { status, data } = await this.s.ask(...a)
    if (status !== 200) throw new Error(`${status} ${data.error ?? ""}`)
    return data
  }
  async look() {
    this.all = await this.ask("GET", "/api/files")
    this.rows = await this.ask("GET", "/api/cards")
    this.texts = {}
    for (const f of this.all) if (f.kind === "note") this.texts[f.path] = await this.ask("GET", `/api/file?path=${encodeURIComponent(f.path)}`)
  }
  files = () => this.all
  cards = () => this.rows
  read = (path) => this.texts[path] ?? Object.values(this.texts)[0]
  state = () => undefined
  rename = (from, to) => this.ask("POST", "/api/rename", { from, to })
  renameFolder = (from, to) => this.ask("POST", "/api/rename-folder", { from, to })
  write = (path, content, baseHash) => this.ask("PUT", "/api/file", { path, content, baseHash })
  create = (path, content) => this.ask("POST", "/api/file", { path, content })
  append = (path, markdown) => this.ask("POST", "/api/append", { path, markdown })
  trash = (path) => this.ask("DELETE", `/api/file?path=${encodeURIComponent(path)}`)
  grade = (key, rating) => this.ask("POST", "/api/grade", { key, rating })
  upload = (name, data) => this.ask("POST", `/api/upload?name=${encodeURIComponent(name)}`, data)
  close = () => stop(this.s)
}
const Tested = kind === "rust" ? Remote : Vault

/** `expected` are texts that have to be in some file, and `check` returns what is wrong. */
async function test(name, files, run, check = () => []) {
  const dir = vaultWith(files)
  const texts = Object.values(files).flatMap((t) => t.match(/unique-\w+/g) ?? [])
  const v = await Tested.open(dir, { watch: true })
  const second = await Vault.open(dir, { watch: true })
  const wrong = []
  let said = "ok"
  try {
    said = JSON.stringify(await run(v, dir, second)) ?? "ok"
  } catch (e) {
    said = `refused: ${e.message.replaceAll(dir, "")}`
  }
  await sleep(1500)
  await v.look?.()
  const there = allFiles(dir)
  const all = there.map((p) => readFileSync(join(dir, p), "utf8")).join("\n")
  for (const t of texts) if (!all.includes(t)) wrong.push(`LOST ${t}`)
  const disk = there.filter((p) => !p.startsWith(".")).sort()
  const fresh = await Vault.open(dir)
  for (const [who, x] of [["first", v], ["second", second], ["new", fresh]]) {
    const seen = x.files().map((f) => f.path).sort()
    if (JSON.stringify(seen) !== JSON.stringify(disk)) wrong.push(`index of the ${who} vault has ${JSON.stringify(seen)}`)
  }
  try {
    wrong.push(...check(fresh, dir, disk))
  } catch (e) {
    wrong.push(`check: ${e.message}`)
  }
  for (const x of [v, second, fresh]) await x.close()
  if (wrong.length) failed++
  say(`${wrong.length ? "WRONG" : "good "} ${name} | ${said} | ${JSON.stringify(disk)}${wrong.length ? ` | ${wrong.join("; ")}` : ""}`)
  rmSync(dir, { recursive: true, force: true })
}
const leads = (note, target, to) => (v) => (v.lead(target, note)?.path === to ? [] : [`[[${target}]] leads to ${v.lead(target, note)?.path}`])
const linked = (note, to) => (v) => {
  const found = v.backlinks(to).some((b) => b.path === note)
  return found ? [] : [`no link from ${note} to ${to}: ${v.read(note).content.trim()}`]
}
const has = (path) => (_, __, disk) => (disk.includes(path) ? [] : [`${path} is missing`])
const both = (...all) => (...a) => all.flatMap((c) => c(...a))

await test("note cell to Cell", { "Bio/cell.md": "unique-a\n", "b.md": "[[cell]] [[Bio/cell]] [x](Bio/cell.md)\n" }, (v) => v.rename("Bio/cell.md", "Bio/Cell.md"), both(has("Bio/Cell.md"), linked("b.md", "Bio/Cell.md")))
await test("folder bio to Bio", { "bio/cell.md": "unique-a [[bio/other]]\n", "bio/other.md": "unique-b\n", "b.md": "[[bio/cell]] [x](bio/cell.md)\n" }, (v) => v.renameFolder("bio", "Bio"), both(has("Bio/cell.md"), linked("b.md", "Bio/cell.md"), linked("Bio/cell.md", "Bio/other.md")))
await test("inner folder and its parent in another case", { "bio/sub/cell.md": "unique-a\n" }, (v) => v.renameFolder("bio/sub", "bio/Sub"), has("bio/Sub/cell.md"))
await test("note to another case of its folder", { "bio/cell.md": "unique-a\n", "b.md": "[[cell]]\n" }, (v) => v.rename("bio/cell.md", "BIO/Cell.md"), (v, d, disk) => (isFolded ? both(has("bio/Cell.md"), linked("b.md", "bio/Cell.md"))(v, d, disk) : has("BIO/Cell.md")(v, d, disk)))
await test("onto a note in another case", { "a.md": "unique-a\n", "Cell.md": "unique-b\n" }, (v) => v.rename("a.md", "cell.md"))
await test("folder onto a folder in another case", { "a/x.md": "unique-a\n", "Bio/x.md": "unique-b\n" }, (v) => v.renameFolder("a", "bio"))
await test("new note over one in another case", { "Cell.md": "unique-a\n" }, (v) => v.write("cell.md", "new\n", null))
if (kind === "ts") await test("import over one in another case", { "Cell.md": "unique-a\n" }, (v) => applyPlan(v, { files: [{ path: "cell.md", content: "one\n" }, { path: "CELL.md", content: "two\n" }], reviews: [], warnings: [] }))
await test("attachment over one in another case", { "Attachments/Image.png": "unique-a" }, (v) => (v.upload ? v.upload("image.png", new Uint8Array(3)) : saveAttachment(v, "image.png", new Uint8Array(3))))
await test("append and trash in another case", { "Bio/Cell.md": "unique-a\n" }, async (v) => { await v.append("bio/cell.md", "unique-z"); return v.trash("BIO/CELL.md") })
await test("trash twice in another case", { "Cell.md": "unique-a\n" }, async (v, dir) => { await v.trash("Cell.md"); writeFileSync(join(dir, "cell.md"), "unique-b\n"); await sleep(400); return v.trash("cell.md") })
await test("NFC to NFD", { "Bio/\u00e9.md": "unique-a\n", "b.md": "[[\u00e9]]\n" }, (v) => v.rename("Bio/\u00e9.md", "Bio/e\u0301.md"), linked("b.md", "Bio/e\u0301.md"))
await test("folder NFD to NFC", { "e\u0301/x.md": "unique-a\n", "b.md": "[[e\u0301/x]]\n" }, (v) => v.renameFolder("e\u0301", "\u00e9"), linked("b.md", "\u00e9/x.md"))
await test("write NFC where NFD is", { "e\u0301.md": "unique-a\n" }, async (v) => { const { content, hash } = v.read(existsSync(join(probe, "e\u0301.md")) ? "\u00e9.md" : "e\u0301.md"); return v.write(isUnicode ? "\u00e9.md" : "e\u0301.md", `${content}more\n`, hash) })
await test("sharp s", { "Stra\u00dfe.md": "unique-a\n" }, (v) => v.create("STRASSE.md", "new\n"))
await test("capital sharp s", { "Stra\u00dfe.md": "unique-a\n" }, (v) => v.create("STRA\u1e9eE.md", "new\n"))
await test("long s", { "cells.md": "unique-a\n" }, (v) => v.create("cell\u017f.md", "new\n"))
await test("rename to a long s", { "cells.md": "unique-a\n", "b.md": "[[cells]]\n" }, (v) => v.rename("cells.md", "cell\u017f.md"))
await test("dotted capital i", { "\u0130a.md": "unique-a\n" }, (v) => v.append("i\u0307a.md", "more"))
await test("final sigma", { "\u03bf\u03c2.md": "unique-a\n" }, (v) => v.append("\u039f\u03a3.md", "more"))
await test("another program changes the case, then a write to the old name", { "cell.md": "unique-a\n" }, async (v, dir) => { const { hash } = v.read("cell.md"); renameSync(join(dir, "cell.md"), join(dir, "Cell.md")); return v.write("cell.md", "unique-a more\n", hash) })
await test("two programs change the case at once", { "cell.md": "unique-a\n", "b.md": "[[cell]]\n" }, async (v, _, second) => (await Promise.allSettled([v.rename("cell.md", "Cell.md"), second.rename("cell.md", "CELL.md")])).map((r) => r.value?.path ?? r.reason.message), (v, _, disk) => linked("b.md", disk.find((p) => p.toLowerCase() === "cell.md"))(v))
await test("graded card, then another case", { "bio/cell.md": "- unique-a >> b\n" }, async (v) => { const c = await v.grade(v.cards()[0].key, 3); await v.rename("bio/cell.md", "bio/Cell.md"); await v.look?.(); return [v.cards().map((x) => x.path), v.state(c.key)?.card.reps] })
if (!isFolded) {
  const two = { "Cell.md": "unique-a\n", "cell.md": "unique-b\n", "b.md": "[[cell]]\n", "c.md": "[[Cell]]\n" }
  await test("two notes, exact links", two, async () => undefined, both(leads("b.md", "cell", "cell.md"), leads("c.md", "Cell", "Cell.md")))
  await test("two notes, one is renamed", two, (v) => v.rename("cell.md", "x.md"), both(has("Cell.md"), has("x.md"), linked("b.md", "x.md"), linked("c.md", "Cell.md")))
  await test("two notes, one onto the other", two, (v) => v.rename("cell.md", "Cell.md"))
  await test("two notes, both to the trash", two, async (v) => [await v.trash("Cell.md"), await v.trash("cell.md")])
  await test("two folders, one onto the other", { "Bio/x.md": "unique-a\n", "bio/x.md": "unique-b\n" }, (v) => v.renameFolder("bio", "Bio"))
  await test("two folders, both to the trash", { "Bio/x.md": "unique-a\n", "bio/x.md": "unique-b\n" }, async (v) => [await v.trash("Bio/x.md"), await v.trash("bio/x.md")])
}
say(`RESULT ${label} ${kind} ${process.platform}: ${failed} cases wrong`)
process.exit(0)
