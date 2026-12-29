import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseCards, parseNote } from "@fermate/core"
import { it } from "vitest"
import { linkMention, preview, unlinked } from "../../../../../packages/core/src/node/notes"
import { Vault } from "../../../../../packages/core/src/node/vault"
import { renderMarkdown } from "../render"
import { Tally, rng } from "../../../../../packages/cli/src/zz/util"

const visible = (md: string) => renderMarkdown(md).replace(/<[^>]*>/g, (t) => (/^<(a|\/a)\b/.test(t) ? "" : t))
const FENCE = ["```\n", "~~~\n", "$$\n", "- ", "  - ", "1. ", "> ", "> [!note] ", "# ", "## ", "| ", "", "", "", "    ", "[^1]: ", "[ref]: ", "- [ ] ", "<div>\n", "%% ", "---\n", "\t"]
const PIECES = ["Zelle", "Zelle", "Zelle", "zelle", "Zellen", " ", " ", " ", "a", ". ", "\n", "\n\n", "\n- ", "[", "]", "(", ")", "[[", "]]", "![[", "|", "`", "``", "$", "$$", "*", "**", "_", "==", "~~", "{{", "}}", "{{c1::", "::", " >> ", "<b>", "</b>", '<a href="', '">', "</a>", "<!--", "-->", "%%", "\\", "http://example.com/", "www.example.com/", "you@example.com", "#", "#tag/", "^", " ^", "![", "](x.md)", "](", "[x]: ", "]: ", "[^", "/", ".md", "&amp;", "<", ">", "\u00e4", "e\u0301", "\u{1f9e0}", ":", "-", "!", "@", "'", "\"", "<https://example.com/", "ref][", "][ref]", "\r\n", "\t", "\ufeff"]

it("links a mention without changing anything else", { timeout: 900_000 }, async () => {
  const tally = new Tally()
  const dir = mkdtempSync(join(tmpdir(), "zz-mention-"))
  writeFileSync(join(dir, "Zelle.md"), "# Zelle\n")
  const PER = 400
  for (let round = 0; round < 60; round++) {
    const texts = new Map<string, string>()
    for (let i = 0; i < PER; i++) {
      const r = rng(round * PER + i + 1)
      const text = Array.from({ length: 1 + r.int(3) }, () => r.pick(FENCE) + Array.from({ length: 1 + r.int(7) }, () => r.pick(PIECES)).join("")).join("\n")
      texts.set(`n${i}.md`, text)
      writeFileSync(join(dir, `n${i}.md`), text)
    }
    const v = await Vault.open(dir)
    for (const [path, before] of texts) {
      const lines = new Set(before.split("\n").map((_, i) => i))
      for (const line of lines) {
        writeFileSync(join(dir, path), before)
        await linkMention(v, path, line, "Zelle.md")
        const after = v.read(path).content
        if (after === before) continue
        const example = { before, after }
        tally.add("linked")
        // Without the brackets it has to be the text from before.
        let at = 0
        while (before[at] === after[at]) at++
        const back = after.slice(0, at) + after.slice(at).replace(/\[\[(?:Zelle\|)?(zelle)\]\]/i, "$1")
        if (back !== before && !/\[\[/.test(before.slice(Math.max(0, at - 3), at + 1))) tally.add("BYTES changed", example)
        const [a, b] = [parseNote(path, before), parseNote(path, after)]
        if (b.links.length !== a.links.length + 1 || !b.links.some((l) => l.target === "Zelle")) tally.add("links are not one more", { ...example, was: a.links, now: b.links })
        if (a.tags.join() !== b.tags.join()) tally.add("tags changed", example)
        const cards = (s: string) => JSON.stringify(parseCards(path, s).map((c) => [c.kind, `${c.front} ${c.back}`.replace(/\[\[(?:Zelle\|)?(zelle)\]\]/gi, "$1")]))
        if (cards(before.replace(/\[\[(?:Zelle\|)?(zelle)\]\]/gi, "$1")) !== cards(after)) tally.add("cards changed", { ...example, was: cards(before), now: cards(after) })
        const [x, y] = [visible(before), visible(after)]
        if (x !== y) tally.add("looks different", { ...example, was: x, now: y })
        const count = (s: string) => renderMarkdown(s).split("data-wikilink").length
        if (count(after) !== count(before) + 1) tally.add("no link more on the page", { ...example, html: renderMarkdown(after) })
      }
    }
    await v.close()
    rmSync(join(dir, ".fermate"), { recursive: true, force: true })
  }
  rmSync(dir, { recursive: true, force: true })
  tally.print("mentions")
})

it("finds plain mentions, and links to headings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zz-mention-"))
  writeFileSync(join(dir, "Zelle.md"), "# Zelle\n")
  const plain = ["Die Zelle ist klein.", "- Die Zelle >> klein", "(Zelle)", "[x] Zelle", "- [ ] Zelle", "Zelle [1]", "Ein [Link](a.md) und Zelle", "**Zelle**", "\"Zelle\"", "Zelle: x", "f[0] Zelle a[1]", "a [ b Zelle", "`x` Zelle", "$x$ Zelle", "Zelle#x", "you@example.com Zelle", "> Zelle", "Zelle\\", "[^1] Zelle", "Zelle/Kern", "Zelle-Kern", "[Zelle]", "(siehe [Zelle] dort)"]
  plain.forEach((t, i) => writeFileSync(join(dir, `p${i}.md`), `${t}\n`))
  const H = "# Doc\n\n## C++ & C#: a/b?\n\none\n\n## Parts\n\ntwo\n\n### Wall\n\nthree\n\n## Other\n\n### Wall\n\nfour\n\n## Wall\n\nfive\n\n## a # b\n\nsix\n\n## [[Zelle]] und mehr\n\nseven\n\n## **Fett** `x`\n\neight\n\n## 1. Punkt\n\nnine\n\n## Doppelt ^id-1\n\nten\n\n## !!!\n\neleven\n"
  writeFileSync(join(dir, "Doc.md"), H)
  const v = await Vault.open(dir)
  const found = new Set(unlinked(v, "Zelle.md").map((l) => l.path))
  console.log("##### mentions that are not offered:", plain.filter((_, i) => !found.has(`p${i}.md`)).map((t) => JSON.stringify(t)).join(", "))
  console.log("##### links to headings")
  for (const a of ["C++ & C#: a/b?", "C C a b", "C++ & C", "Wall", "Parts#Wall", "Other#Wall", "Doc#Other#Wall", "Doc#Wall", "a # b", "a b", "Zelle und mehr", "[[Zelle]] und mehr", "Fett x", "**Fett** `x`", "1. Punkt", "1 Punkt", "Doppelt", "!!!", "???", "nope", "Parts#nope", "nope#Wall", " wall ", "WALL", "^id-1"]) {
    try {
      const p = preview(v, `Doc#${a}`)
      console.log(`${JSON.stringify(a)} -> ${JSON.stringify((p as unknown as { markdown?: string; content?: string }).markdown ?? p).slice(0, 220)}`)
    } catch (e) {
      console.log(`${JSON.stringify(a)} -> ${e}`)
    }
  }
  await v.close()
  rmSync(dir, { recursive: true, force: true })
})
