// Compares the parser with the one before the second round. Usage: tsx recheck/fuzz.ts (needs packages/core/old)
import * as now from "../packages/core/src/index"
import * as nowMd from "../packages/core/src/markdown"
import * as nowEdit from "../packages/core/src/edit"
// @ts-expect-error made by the workflow
import * as old from "../packages/core/old/index"
// @ts-expect-error made by the workflow
import * as oldMd from "../packages/core/old/markdown"
// @ts-expect-error made by the workflow
import * as oldEdit from "../packages/core/old/edit"

// @ts-expect-error made by the workflow
import * as oldCards from "../packages/mcp/old/cards"
import * as nowCards from "../packages/mcp/src/cards"

const PIECES = ["a", "b c", " ", "  ", "\t", "\n", "\n", "\n\n", "- ", "  - ", "1. ", "# ", "## ", "> ", ">>", "<<", "<>", "::", ";;", ">>>", ">>1.", "{{", "}}", "{{c1::", "}", "{", "[[", "]]", "[", "]", "](", ")", "(", "](<", ">", "<", "x.md", "p.pdf#page=2", "|", "\\|", "\\", "`", "``", "```", "~~~", "$", "$$", "$$\n", "\\$", "%%", "<!--", "-->", "http://a.b", "<https://a.b", "https://a.b/c)", "!", "\"", "'", " \"t\"", " ^id-1", " ^g-abcdef", "#tag", "#", "---\n", "---\nk: \"[[x]]\"\n---\n", "| a | b |\n| --- | --- |\n", "ä", "🧠", "\r\n", "*", "**", "==", "."]
let seed = Number(process.argv[2] ?? 1)
const random = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n)
const runs = Number(process.argv[3] ?? 400_000)
const diffs = new Map<string, { n: number; first: string; was: string; is: string }>()
/** The order of the properties does not matter. */
const inOrder = (_: string, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v)
const compare = (what: string, src: string, was: unknown, is: unknown) => {
  const [a, b] = [JSON.stringify(was, inOrder), JSON.stringify(is, inOrder)]
  if (a === b) return
  const d = diffs.get(what)
  if (!d) diffs.set(what, { n: 1, first: src, was: a, is: b })
  else {
    d.n++
    if (src.length < d.first.length) Object.assign(d, { first: src, was: a, is: b })
  }
}
for (let i = 0; i < runs; i++) {
  const src = Array.from({ length: 2 + random(22) }, () => PIECES[random(PIECES.length)]).join("")
  compare("blocks", src, oldMd.parseBlocks(src), nowMd.parseBlocks(src))
  const [a, b] = [oldMd.parseNote("n.md", src), nowMd.parseNote("n.md", src)]
  compare("links", src, a.links, b.links)
  compare("tags", src, a.tags, b.tags)
  compare("title", src, a.title, b.title)
  compare("cards", src, old.parseCards("n.md", src), now.parseCards("n.md", src))
  compare("unlinkable", src, oldMd.maskUnlinkable(oldMd.maskInline(src)), nowMd.maskUnlinkable(nowMd.maskInline(src)))
  compare("literal", src, oldCards.literal(src), nowCards.literal(src))
  const temps = now.parseCards("n.md", src).map((c) => c.tempId)
  const bare = (s: string) => s.replace(/\^g-[a-z0-9]{6}/g, "^ID")
  compare("ids", src, bare(oldEdit.assignIds("n.md", src, temps).source), bare(nowEdit.assignIds("n.md", src, temps).source))
}
for (const [what, d] of diffs) console.log(`DIFF ${what}: ${d.n} of ${runs}\n  ${JSON.stringify(d.first)}\n  was ${d.was}\n  is  ${d.is}`)
console.log(diffs.size ? "different" : "the same")
