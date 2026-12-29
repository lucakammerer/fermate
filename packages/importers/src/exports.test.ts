import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseCards, parseNote } from "@fermate/core"
import { Vault, applyPlan } from "@fermate/core/node"
import { strToU8, zipSync } from "fflate"
import { afterEach, describe, expect, it } from "vitest"
import { IMPORTERS, readSource } from "./index"

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tempDir = () => {
  dirs.push(realpathSync(mkdtempSync(join(tmpdir(), "fermate-export-"))))
  return dirs.at(-1)!
}

type Files = Record<string, string | Uint8Array>
const bytes = (c: string | Uint8Array) => (typeof c === "string" ? strToU8(c) : c)
const show = (c: string | Uint8Array) => (typeof c === "string" ? c : new TextDecoder().decode(c))

function plan(kind: string, files: Files) {
  const p = IMPORTERS[kind](new Map(Object.entries(files).map(([path, c]) => [path, bytes(c)])))
  return { warnings: p.warnings, files: Object.fromEntries(p.files.map((f) => [f.path, show(f.content)])), paths: p.files.map((f) => f.path) }
}

/** Where each link of a note leads after the import. */
async function linksIn(kind: string, files: Files, note: string): Promise<(string | undefined)[]> {
  const vault = await Vault.open(tempDir())
  try {
    await applyPlan(vault, IMPORTERS[kind](new Map(Object.entries(files).map(([path, c]) => [path, bytes(c)]))))
    return parseNote(note, vault.read(note).content).links.map((l) => vault.resolve(l.target, note))
  } finally {
    await vault.close()
  }
}

const zipped = (files: Files, change = (b: Buffer) => b, name = "export.zip") => {
  const path = join(tempDir(), name)
  writeFileSync(path, change(Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, bytes(v)]))))))
  return path
}

const id = (n: number) => String(n).padStart(32, "0123456789abcdef")

describe("reading an export", () => {
  it("keeps private letters that look like hidden code", () => {
    const text = "a \uE0015\uE002 b `\uE0010\uE002` c\n"
    for (const kind of ["remnote", "notion"]) expect(Object.values(plan(kind, { "P.md": text }).files)).toEqual([text])
  })

  it("does not replace what the user changed since the last import", async () => {
    const uuid = "11111111-1111-4111-8111-111111111111"
    const exports: [string, Files][] = [
      ["logseq", { "pages/Cell.md": `- wall #card\n  id:: ${uuid}\n\t- outside\n` }],
      ["remnote", { "r.json": JSON.stringify({ docs: [{ _id: "a", key: ["Cell"], children: ["b", "c"] }, { _id: "b", key: ["wall"], value: ["outside"], parent: "a" }, { _id: "c", key: [{ i: "q", _id: "b" }], parent: "a" }] }) }],
    ]
    for (const [kind, files] of exports) {
      const vault = await Vault.open(tempDir())
      try {
        const apply = () => applyPlan(vault, IMPORTERS[kind](new Map(Object.entries(files).map(([path, c]) => [path, bytes(c)]))))
        await apply()
        const { path, blockId } = vault.cards()[0]
        await vault.write(path, vault.read(path).content.replace("outside", "my own answer"))
        expect((await apply()).renamed).toHaveLength(1)
        expect(vault.cards().map((c) => [c.path, c.back])).toEqual([[path, expect.stringContaining("my own answer")]])
        expect(vault.locateBlock(blockId!)?.path).toBe(path)
      } finally {
        await vault.close()
      }
    }
  })

  it("reads equal names, many signs and long lines of them at once", () => {
    const start = performance.now()
    const pages = Object.fromEntries(Array.from({ length: 8000 }, (_, i) => [`Untitled ${id(i)}.md`, "# Untitled"]))
    expect(plan("notion", pages).files["Notion/Untitled (8000).md"]).toBeDefined()
    plan("remnote", { "r.json": JSON.stringify({ docs: [{ _id: "a", key: ["std::a b>>c ".repeat(20_000)] }] }) })
    plan("remnote", { "P.txt": "~".repeat(80_000) })
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it("reads names with umlauts from zips of the Finder and of Windows", () => {
    // The Finder writes UTF-8 without the flag that says so.
    const withoutFlag = (b: Buffer) => {
      for (const [mark, at] of [["PK\x03\x04", 6], ["PK\x01\x02", 8]] as const) for (let i = b.indexOf(mark); i >= 0; i = b.indexOf(mark, i + 1)) b.writeUInt16LE(b.readUInt16LE(i + at) & ~0x800, i + at)
      return b
    }
    expect([...readSource(zipped({ "Übung.md": "a", "b.md": "b" }, withoutFlag)).keys()]).toEqual(["Übung.md", "b.md"])
    const windows = (b: Buffer) => {
      for (let i = b.indexOf("Qbung"); i >= 0; i = b.indexOf("Qbung", i + 1)) b[i] = 0x9a
      return b
    }
    expect([...readSource(zipped({ "Qbung.md": "a", "b.md": "b" }, windows)).keys()]).toEqual(["Übung.md", "b.md"])
  })

  it("leaves names alone that the zip marks as UTF-8", async () => {
    const [mas, pagina] = [`m\u00e1s ${id(1)}.md`, `P\u00e1gina \u00a3 ${id(2)}.md`]
    const files = { [mas]: "# m\u00e1s", [pagina]: "# P\u00e1gina", [`Home ${id(3)}.md`]: `[P\u00e1gina](${encodeURIComponent(pagina)})` }
    const notion = IMPORTERS.notion(readSource(zipped(files)))
    expect(Object.fromEntries(notion.files.map((f) => [f.path, f.content]))).toMatchObject({ "Notion/m\u00e1s.md": "# m\u00e1s", "Notion/P\u00e1gina \u00a3.md": "# P\u00e1gina", "Notion/Home.md": "[[P\u00e1gina \u00a3|P\u00e1gina]]" })
    // One zip can have names with and without the mark.
    const mixed = (b: Buffer) => {
      for (let i = b.indexOf("PK\x01\x02"); i >= 0; i = b.indexOf("PK\x01\x02", i + 1)) if (b.indexOf("\u00dcbung", i) === i + 46) b.writeUInt16LE(0, i + 8)
      return b
    }
    expect([...readSource(zipped({ "m\u00e1s.md": "a", "\u00dcbung.md": "b", "caf\u00e9.md": "c" }, mixed)).keys()]).toEqual(["m\u00e1s.md", "\u00dcbung.md", "caf\u00e9.md"])
    // Large zips have a second end, only that one knows where the directory starts.
    const large = (b: Buffer) => {
      const end = b.length - 22
      const more = Buffer.alloc(76)
      more.writeUInt32LE(0x06064b50, 0)
      more.writeUInt32LE(b.readUInt16LE(end + 8), 32)
      more.writeUInt32LE(b.readUInt32LE(end + 16), 48)
      more.writeUInt32LE(0x07064b50, 56)
      more.writeUInt32LE(end, 64)
      b.writeUInt32LE(0xffffffff, end + 16)
      return Buffer.concat([b.subarray(0, end), more, b.subarray(end)])
    }
    expect([...readSource(zipped({ "m\u00e1s.md": "a", "caf\u00e9.md": "c" }, large)).keys()]).toEqual(["m\u00e1s.md", "caf\u00e9.md"])
  })

  it("reads the zips inside of a Notion export", () => {
    const part = (files: Files) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, bytes(v)])))
    const path = zipped({ "Export-1-Part-1.zip": part({ "a.md": "a" }), "Export-1-Part-2.zip": part({ "b/c.png": "c" }) })
    expect([...readSource(path).keys()]).toEqual(["a.md", "b/c.png"])
    // This folder says which of its files are pages.
    expect([...readSource(zipped({ "pages/a.md": "a" })).keys()]).toEqual(["pages/a.md"])
    // A zip that holds itself would never end.
    const deep = part({ "x-Part-1.zip": part({ "a.md": "a" }) })
    expect([...readSource(zipped({ "Export-Part-1.zip": deep })).keys()]).toEqual(["x-Part-1.zip"])
  })

  it("tells what it does not read", () => {
    const dir = tempDir()
    writeFileSync(join(dir, "a.md"), "a")
    symlinkSync(join(dir, "a.md"), join(dir, "link.md"))
    expect(IMPORTERS.markdown(readSource(dir)).warnings).toEqual([expect.stringContaining("link.md")])
    const outside = IMPORTERS.markdown(readSource(zipped({ "a.md": "a", "../evil.md": "b" })))
    expect([outside.files.map((f) => f.path), outside.warnings]).toEqual([["Imported/a.md"], [expect.stringContaining("../evil.md")]])
  })

  it("does not change notes that are not UTF-8", () => {
    const latin1 = Buffer.from("- \xdcbung >> x", "latin1")
    for (const [kind, path] of [["notion", "a.md"], ["logseq", "pages/a.md"], ["remnote", "a.md"], ["remnote", "a.txt"]]) {
      const p = IMPORTERS[kind](new Map([[path, new Uint8Array(latin1)]]))
      expect([Buffer.from(p.files[0].content).equals(latin1), p.warnings], kind + path).toEqual([true, [expect.stringContaining("not UTF-8")]])
    }
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("- Übung >> x", "utf16le")])
    expect(plan("remnote", { "a.txt": utf16 }).files["RemNote/a.md"]).toBe("- Übung >> x\n")
  })
})

describe("Notion", () => {
  it("keeps pages with the same title apart, and their links", async () => {
    const files = {
      [`Home ${id(1)}.md`]: `# Home\n\n[Notes](A%20${id(2)}/Notes%20${id(3)}.md) [Notes](Notes%20${id(4)}.md) [notes](notes%20${id(5)}.md)`,
      [`A ${id(2)}/Notes ${id(3)}.md`]: "# Notes\n\nin A",
      [`Notes ${id(4)}.md`]: "# Notes\n\nfirst",
      [`notes ${id(5)}.md`]: "# notes\n\nsecond",
    }
    expect(plan("notion", files).paths.sort()).toEqual(["Notion/A/Notes.md", "Notion/Home.md", "Notion/Notes.md", "Notion/notes (2).md"])
    expect(await linksIn("notion", files, "Notion/Home.md")).toEqual(["Notion/A/Notes.md", "Notion/Notes.md", "Notion/notes (2).md"])
  })

  it("rewrites links with umlauts, brackets and signs that a link cannot have", async () => {
    const files = {
      [`Home ${id(1)}.md`]: `# Home\n\n[Übung (1)](%C3%9Cbung%20(1)%20${id(2)}.md)\n[Teil [a]](%C3%9Cbung%20(1)%20${id(2)}.md)\n[C#](C#%20${id(3)}.md) ![](Home/x%23y.png)\n[web](https://a.b/c.md) [gone](gone.md)`.replace("C#%20", "C%23%20"),
      [`U\u0308bung (1) ${id(2)}.md`]: "# Übung (1)",
      [`C# ${id(3)}.md`]: "# C#",
      "Home/x#y.png": "png",
    }
    const home = plan("notion", files).files["Notion/Home.md"]
    expect(home).toBe("# Home\n\n[[Übung (1)]]\n[[Übung (1)|Teil (a)]]\n[[C-|C#]] ![[x-y.png]]\n[web](https://a.b/c.md) [gone](gone.md)")
    expect((await linksIn("notion", files, "Notion/Home.md")).slice(0, 4)).toEqual(["Notion/Übung (1).md", "Notion/Übung (1).md", "Notion/C-.md", "Notion/Home/x-y.png"])
  })

  it("reads a line with an open bracket and many links at once", async () => {
    const link = `[x](x%20${id(2)}.md)`
    const files = { [`Home ${id(1)}.md`]: `# Home\n\n[ ${`${link} `.repeat(32)}\n[![a [b]](x%20${id(2)}.md)](https://a.b)`, [`x ${id(2)}.md`]: "# x" }
    expect(plan("notion", files).files["Notion/Home.md"]).toBe(`# Home\n\n[ ${"[[x]] ".repeat(32)}\n[![[x|a (b)]]](https://a.b)`)
  })

  it("keeps an image that is a link", async () => {
    const files = { [`Home ${id(1)}.md`]: `# Home\n\n[![](Home/i.png)](x%20${id(2)}.md)`, [`x ${id(2)}.md`]: "# x", "Home/i.png": "png" }
    expect(plan("notion", files).files["Notion/Home.md"]).toBe("# Home\n\n![[i.png]] [[x]]")
    expect(await linksIn("notion", files, "Notion/Home.md")).toEqual(["Notion/Home/i.png", "Notion/x.md"])
  })

  it("leaves code and nested toggles alone", () => {
    const page = `# Page\n\n- Toggle\n    \n    inside\n    - Toggle in it\n        \n        deep\n\n\`\`\`md\n[a](Page%20${id(1)}.md)\n\n\n\nx\n\`\`\`\n\`[a](Page%20${id(1)}.md)\``
    expect(plan("notion", { [`Page ${id(1)}.md`]: page }).files["Notion/Page.md"]).toBe(page)
  })

  it("takes only properties for frontmatter, and writes YAML that can be read", () => {
    const files = {
      [`Task ${id(1)}.md`]: "# Task\n\nNote: this is a sentence.\nIt goes on.",
      [`DB ${id(2)}.csv`]: 'Name,@who,"Due Date"\nRow,"a: ""b""",1. May\n',
      [`DB ${id(2)}/Row ${id(3)}.md`]: '# Row\n\nDue Date: 1. May\n@who: a: "b"\n\nText',
    }
    const out = plan("notion", files).files
    expect(out["Notion/Task.md"]).toBe(files[`Task ${id(1)}.md`])
    expect(parseNote("", out["Notion/DB/Row.md"]).frontmatter).toEqual({ due_date: "1. May", "@who": 'a: "b"' })
    // A newer export has no id in the name of the folder. Only the CSV knows that a full sentence is a property.
    const newer = plan("notion", { [`DB ${id(2)}.csv`]: "Name,Note\nRow,It works.\n", [`DB/Row ${id(3)}.md`]: "# Row\n\nNote: It works." })
    expect(parseNote("", newer.files["Notion/DB/Row.md"]).frontmatter).toEqual({ note: "It works." })
  })

  it("takes the CSV with all rows of a database and leads links to it", async () => {
    const files = {
      [`Home ${id(1)}.md`]: `# Home\n\n[DB](DB%20${id(2)}.csv)`,
      [`DB ${id(2)}.csv`]: "Name\na\n",
      [`DB ${id(2)}_all.csv`]: "Name\r\na\r\n\"b |\r\nc\"\r\n",
    }
    const out = plan("notion", files)
    expect(out.paths.sort()).toEqual(["Notion/DB.md", "Notion/Home.md"])
    expect(out.files["Notion/DB.md"]).toBe("# DB\n\n| Name |\n| --- |\n| a |\n| b \\| c |\n")
    expect(await linksIn("notion", files, "Notion/Home.md")).toEqual(["Notion/DB.md"])
  })

  it("imports pages with names that a file or Fermate cannot have", async () => {
    const files = { [`.NET ${id(1)}.md`]: "# .NET", [` ${id(2)}.md`]: "# ", [`${"ü".repeat(130)} ${id(3)}.md`]: "# long", [`con ${id(4)}.md`]: "# con" }
    const vault = await Vault.open(tempDir())
    try {
      expect((await applyPlan(vault, IMPORTERS.notion(readSource(zipped(files))))).written.length).toBe(4)
      expect(vault.files().map((f) => f.path)).toEqual(["Notion/-NET.md", "Notion/Untitled.md", "Notion/con-.md", `Notion/${"ü".repeat(98)}.md`])
    } finally {
      await vault.close()
    }
  })

  it("keeps an attachment apart from the folder of a page with its name", async () => {
    const files = {
      [`Home ${id(1)}.md`]: `# Home\n\n[LICENSE](Home%20${id(1)}/LICENSE) [Sub](Home%20${id(1)}/LICENSE%20${id(2)}/Sub%20${id(3)}.md)`,
      [`Home ${id(1)}/LICENSE`]: "MIT",
      [`Home ${id(1)}/LICENSE ${id(2)}/Sub ${id(3)}.md`]: "# Sub",
    }
    expect(await linksIn("notion", files, "Notion/Home.md")).toEqual(["Notion/Home/LICENSE", "Notion/Home/LICENSE (2)/Sub.md"])
  })

  it("says that pages of a HTML export do not become notes", () => {
    expect(plan("notion", { [`Page ${id(1)}.html`]: "<html>" }).warnings).toEqual([expect.stringContaining("HTML")])
  })
})

describe("Logseq", () => {
  const uuid = (n: number) => `6650c1a2-1111-4222-8333-${String(n).padStart(12, "0")}`

  it("keeps block references that lead somewhere, with their text", () => {
    const { files } = plan("logseq", {
      "pages/a.md": `- first line\n  id:: ${uuid(1)}\n  second line\n- id:: ${uuid(2)}\n  \`\`\`js\n  id:: x\n  \`\`\`\n- end`,
      "pages/b.md": `- ((${uuid(1)})) [text](((${uuid(2)}))) ((${uuid(3)})) {{embed ((${uuid(1)}))}} \`((${uuid(1)}))\``,
    })
    const note = parseNote("a.md", files["Logseq/a.md"])
    expect(note.blocks.filter((b) => b.id).map((b) => [b.id, b.text])).toEqual([
      ["lq-000000000001", "first line\nsecond line"],
      ["lq-000000000002", "```js\nid:: x\n```"],
    ])
    expect(files["Logseq/b.md"]).toBe(`- [[a#^lq-000000000001]] [[a#^lq-000000000002|text]] ((${uuid(3)})) ![[a#^lq-000000000001]] \`((${uuid(1)}))\`\n`)
  })

  it("leads page links to the file of the page", async () => {
    const files = {
      "logseq/config.edn": ';; :journal/page-title-format "yyyy"\n{:journal/page-title-format "EEE, dd.MM.yyyy"}',
      "pages/a.md": "- [[What is it?]] [[old/name]] [[Fri, 01.03.2024]] [[no page]] [label]([[A/B]]) ![x](../assets/p%20q.png){:height 10, :width 20}",
      "pages/What is it%3F.md": "- x",
      "pages/old.name.md": "title:: old/name\n\n- x",
      "pages/A___B.md": "- x",
      "journals/2024_03_01.md": "- x",
      "assets/p q.png": "png",
    }
    const out = plan("logseq", files)
    expect(out.files["Logseq/a.md"]).toBe("- [[What is it-|What is it?]] [[old.name|old/name]] [[2024-03-01|Fri, 01.03.2024]] [[no page]] [[A/B|label]] ![[p q.png|x]]\n")
    expect(await linksIn("logseq", files, "Logseq/a.md")).toEqual(["Logseq/What is it-.md", "Logseq/old.name.md", "Logseq/Journal/2024-03-01.md", undefined, "Logseq/A/B.md", "Logseq/assets/p q.png"])
  })

  it("keeps the text of properties and makes no cards of them", () => {
    const { files } = plan("logseq", { "pages/a.md": "author:: [[Anna]], who wrote [[Cell]]\ntags:: bio, [[big, exam]]\nalias:: b\ntype:: 1\ntype:: 2\n\n- source:: a book\n- x\n  übung:: 3" })
    const note = parseNote("a.md", files["Logseq/a.md"])
    expect(note.frontmatter).toEqual({ author: "[[Anna]], who wrote [[Cell]]", tags: ["bio", "big, exam"], aliases: "b", type: "1", "type (2)": "2" })
    expect(files["Logseq/a.md"]).toContain("- source: a book\n- x\n  übung: 3\n")
    expect(parseCards("a.md", files["Logseq/a.md"])).toEqual([])
  })

  it("makes the cards that Logseq has, and no others", () => {
    const { files, warnings } = plan("logseq", {
      "pages/a.md": [
        "- What is std::vector? #card",
        "  card-repeats:: 3",
        "  - a list",
        "- line one #card",
        "  line two",
        "  - answer",
        "- {{cloze $\\frac{a}{b}$}} is a {{cloze fraction\\\\hint}} #card",
        "- no card #card-game #cards",
        "- {{query (todo now)}}",
        "- {{video https://a.b/c}}",
        "- `#card`",
      ].join("\n"),
    })
    expect(parseCards("a.md", files["Logseq/a.md"]).map((c) => [c.front, c.back])).toEqual([
      ["What is `std::vector`?", "- a list"],
      ["line one\nline two", "- answer"],
      ['<mark class="cloze">[…]</mark> is a fraction (hint)', '<mark class="cloze">$\\frac{a}{b}$</mark> is a fraction (hint)'],
      ['$\\frac{a}{b}$ is a <mark class="cloze">[…]</mark> (hint)', '$\\frac{a}{b}$ is a <mark class="cloze">fraction</mark> (hint)'],
    ])
    expect(files["Logseq/a.md"]).toContain("- no card #card-game #cards\n- `{{query (todo now)}}`\n- https://a.b/c\n- `#card`\n")
    expect(warnings).toEqual([expect.stringContaining("1 cards start again")])
  })

  it("keeps formulas with several lines in a cloze", () => {
    const formula = "$\\begin{pmatrix}1\\\\2\\\\3\\end{pmatrix}$"
    const { files } = plan("logseq", { "pages/a.md": `- {{cloze ${formula}}} #card\n- {{cloze ${formula}\\\\a vector\\\\of 3}} #card` })
    expect(files["Logseq/a.md"]).toBe(`- {{${formula}}}\n- {{${formula}}} (a vector\\\\of 3)\n`)
    expect(parseCards("a.md", files["Logseq/a.md"]).map((c) => c.back)).toEqual([`<mark class="cloze">${formula}</mark>`, `<mark class="cloze">${formula}</mark> (a vector\\\\of 3)`])
  })

  it("tells of cards whose tag stands below an empty line", () => {
    const { files, warnings } = plan("logseq", { "pages/a.md": "- question\n\n  more #card\n  - answer\n- plain\n\n  text" })
    expect(files["Logseq/a.md"]).toContain("  more #card\n")
    expect(warnings).toEqual([expect.stringMatching(/^1 cards have an empty line/)])
  })

  it("copies what it cannot convert and says so", () => {
    const out = plan("logseq", { "pages/a.md": "- a", "pages/b.org": "* b", "whiteboards/w.edn": "{}", "draws/d.excalidraw": "{}", "logseq/custom.css": "" })
    expect(out.paths.sort()).toEqual(["Logseq/a.md", "Logseq/draws/d.excalidraw", "Logseq/pages/b.org", "Logseq/whiteboards/w.edn"])
    expect(out.warnings).toEqual([expect.stringContaining("b.org"), expect.stringContaining("w.edn")])
  })
})

describe("RemNote", () => {
  const json = (...docs: object[]) => ({ "rem.json": JSON.stringify({ docs }), "files/cell.png": "png" })
  const ref = (_id: string) => ({ i: "q", _id })

  it("reads a backup whose rems mention each other", () => {
    const { files, warnings } = plan("remnote", json({ _id: "d", key: ["Doc ", ref("a")], children: ["a"] }, { _id: "a", key: ["see ", ref("d")], parent: "d" }))
    expect(warnings).toEqual([])
    expect(Object.values(files).join()).toContain("- see [[Doc see")
  })

  it("keeps the kind of cards, clozes, math, images and links", async () => {
    const source = json(
      { _id: "d", key: ["Bio"], children: ["a", "b", "c", "x"] },
      { _id: "a", key: ["Cell"], value: ["unit of life"], type: 1, parent: "d", children: ["f"] },
      { _id: "f", key: ["Size"], value: ["a >> b ", { i: "x", text: "10^{-5}" }], type: 2, parent: "a" },
      { _id: "b", key: [{ i: "m", text: "DNA", cId: "1" }, " is in the ", { i: "m", text: "nucleus ", b: true, cId: "2" }], parent: "d" },
      { _id: "c", key: ["std::vector"], value: [{ i: "i", url: "%LOCAL_FILE%cell.png" }, ref("f")], parent: "d" },
      { _id: "x", key: ["only the parent knows it"], parent: "d" },
    )
    const out = plan("remnote", source)
    expect(out.files["RemNote/Bio.md"]).toBe(
      "# Bio\n\n- Cell :: unit of life\n  - Size ;; a >> b $10^{-5}$ ^rn-f\n- {{DNA}} is in the {{**nucleus**}}\n- `std::vector` >> ![[cell.png]][[Bio#^rn-f|Size]]\n- only the parent knows it\n".replace("a >> b", "a `>>` b"),
    )
    expect(await linksIn("remnote", source, "RemNote/Bio.md")).toEqual(["RemNote/files/cell.png", "RemNote/Bio.md"])
  })

  it("makes clozes of links and images, and embeds local sound", async () => {
    const source = json(
      { _id: "d", key: ["Bio"], children: ["a", "b", "c"] },
      { _id: "a", key: ["Cell"], parent: "d" },
      { _id: "b", key: ["the ", { ...ref("a"), cId: "1" }, " lives, ", { i: "i", url: "https://a/b.png", cId: "2" }], parent: "d" },
      { _id: "c", key: ["says"], value: [{ i: "a", url: "%LOCAL_FILE%x.mp3" }, { i: "a", url: "https://a/c.mp3" }], parent: "d" },
    )
    const files = { ...source, "files/x.mp3": "mp3" }
    const bio = plan("remnote", files).files["RemNote/Bio.md"]
    expect(bio).toBe("# Bio\n\n- Cell ^rn-a\n- the {{[[Bio#^rn-a|Cell]]}} lives, {{![](https://a/b.png)}}\n- says >> ![[x.mp3]][a](https://a/c.mp3)\n")
    expect(parseCards("a.md", bio).map((c) => c.kind)).toEqual(["cloze", "cloze", "basic"])
    expect(await linksIn("remnote", files, "RemNote/Bio.md")).toEqual(["RemNote/Bio.md", "RemNote/files/x.mp3"])
  })

  it("drops no document and no rem without children", () => {
    const { files } = plan("remnote", json({ _id: "a", key: ["Bio"], children: ["c"] }, { _id: "b", key: ["bio"], value: ["life"], children: ["d"] }, { _id: "c", key: ["1"] , parent: "a" }, { _id: "d", key: ["2"], parent: "b" }, { _id: "e", key: ["lonely"], value: ["card"] }, { _id: "g", key: [], children: ["h"] }, { _id: "h", key: ["3"], parent: "g" }))
    delete files["RemNote/files/cell.png"]
    expect(files).toEqual({
      "RemNote/Bio.md": "# Bio\n\n- 1\n",
      "RemNote/bio (2).md": "# bio\n\n- bio >> life\n- 2\n",
      "RemNote/Untitled.md": "# Untitled\n\n- 3\n",
      "RemNote/Loose rems.md": "# Loose rems\n\n- lonely >> card\n",
    })
  })

  it("keeps a document that has only a title, and an image in a title", async () => {
    const source = json(
      { _id: "a", key: ["To do"], children: ["b"] },
      { _id: "b", key: [], parent: "a" },
      { _id: "c", key: ["Home"], children: ["d"] },
      { _id: "d", key: [ref("a")], parent: "c" },
      { _id: "e", key: ["Cell ", { i: "i", url: "%LOCAL_FILE%cell.png" }], children: ["f"] },
      { _id: "f", key: ["x"], parent: "e" },
      { _id: "g", key: [], children: ["h"] },
      { _id: "h", key: [], parent: "g" },
    )
    const { files } = plan("remnote", source)
    delete files["RemNote/files/cell.png"]
    expect(files).toEqual({ "RemNote/To do.md": "# To do\n", "RemNote/Home.md": "# Home\n\n- [[To do]]\n", "RemNote/Cell.md": "# Cell\n\n- Cell ![[cell.png]]\n- x\n" })
    expect(await linksIn("remnote", source, "RemNote/Home.md")).toEqual(["RemNote/To do.md"])
  })

  it("keeps the text of a mention whose rem is gone, and names what is missing", () => {
    const gone = { ...ref("x"), textOfDeletedRem: ["old ", { i: "m", text: "name" }] }
    const { files, warnings } = plan("remnote", json({ _id: "a", key: ["A"], children: ["b"] }, { _id: "b", key: [gone, { i: "p" }], parent: "a" }, { _id: "c", key: ["1"], parent: "d" }, { _id: "d", key: ["2"], parent: "c" }))
    expect(files["RemNote/A.md"]).toBe("# A\n\n- old name\n")
    expect(warnings).toEqual([expect.stringMatching(/^2 rems of rem\.json belong to no document/), expect.stringMatching(/^1 places of rem\.json/)])
  })

  it("reads rems that are nested thousands of times", () => {
    const docs = Array.from({ length: 12_000 }, (_, i) => ({ _id: `${i}`, key: ["x"], children: [`${i + 1}`], parent: i ? `${i - 1}` : null }))
    expect(plan("remnote", json(...docs)).files["RemNote/x.md"].slice(-5)).toBe(" - x\n")
  })

  it("reads names that name others many times", () => {
    const many = (id: string) => ["x", ...Array.from({ length: 60 }, () => ref(id))]
    const { files } = plan("remnote", json({ _id: "a", key: many("a"), children: ["b"] }, { _id: "b", key: ["y"], parent: "a" }))
    const text = Object.values(files).join()
    expect(text).toContain("- y\n")
    expect(text.length).toBeLessThan(100_000)
  })

  it("names a damaged backup and imports the rest", () => {
    const damaged = [{ docs: [null] }, { docs: [{ _id: "a", key: "text" }] }, { docs: [{ _id: "a", key: [null] }] }, { docs: [{ key: ["a"] }] }, { docs: null }, null]
    const files = Object.fromEntries(damaged.map((d, i) => [`${i}.json`, JSON.stringify(d)]))
    const out = plan("remnote", { ...files, "a.md": "text" })
    expect([out.paths, out.warnings]).toEqual([["RemNote/a.md"], damaged.map((_d, i) => `Could not read ${i}.json as a RemNote JSON export`)])
    // An image that is not a file of the export, and ids that are numbers.
    const odd = plan("remnote", json({ _id: 1, key: ["Bio"], children: [2] }, { _id: 2, key: [{ i: "i", url: "%LOCAL_FILE%rem.json" }, ref(2 as never)], parent: 1 }))
    expect(odd.files["RemNote/Bio.md"]).toBe("# Bio\n\n- ![](rem.json)[[Bio#^rn-2]] ^rn-2\n")
  })

  it("leaves code in text exports alone", () => {
    const code = "```py\ndef f():\n\treturn 1\n\n\n\nx\n```"
    expect(plan("remnote", { "a.txt": `Q >> A\n${code}\nend` }).files["RemNote/a.md"]).toBe(`- Q >> A\n${code}\n- end\n`)
  })
})

describe("Markdown", () => {
  it("imports a folder that has notes with a dot in front", async () => {
    const vault = await Vault.open(tempDir())
    try {
      const p = IMPORTERS.markdown(readSource(zipped({ ".NET.md": "a", "b.md": "b", ".obsidian/x.md": "c" })))
      expect((await applyPlan(vault, p)).written).toEqual(["Imported/-NET.md", "Imported/b.md"])
      expect(p.warnings).toEqual([expect.stringContaining(".NET.md")])
    } finally {
      await vault.close()
    }
  })
})
