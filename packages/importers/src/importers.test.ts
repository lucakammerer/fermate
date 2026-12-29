import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Vault, applyPlan, resolvePlan } from "@fermate/core/node"
import { zipSync } from "fflate"
import { afterEach, describe, expect, it } from "vitest"
import { IMPORTERS, readSource } from "./index"

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "fermate-src-"))
  dirs.push(dir)
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), c)
  }
  return dir
}

const plan = (kind: string, files: Record<string, string>) => {
  const p = IMPORTERS[kind](readSource(fixture(files)))
  return Object.fromEntries(p.files.map((f) => [f.path, typeof f.content === "string" ? f.content : new TextDecoder().decode(f.content)]))
}

describe("importers", () => {
  it("turns RemNote TXT exports into card outlines", () => {
    const out = plan("remnote", { "Bio.txt": "Mitose >> Zellteilung\nMeiose >>>\n\tReduktionsteilung\n\tKeimzellen\n- Hund <> dog\n" })
    expect(out["RemNote/Bio.md"]).toBe("- Mitose >> Zellteilung\n- Meiose >>>\n  - Reduktionsteilung\n  - Keimzellen\n- Hund <> dog\n")
  })

  it("converts Logseq properties, block refs, cards and file names", () => {
    const uuid = "6650c1a2-1111-4222-8333-444455556666"
    const out = plan("logseq", {
      "pages/Biology___Cells.md": `title:: Cells\ntags:: [[bio]], [[exam]]\n\n- Mitochondria #card\n  id:: ${uuid}\n  collapsed:: true\n  - powerhouse of the cell\n- TODO read chapter 2\n- The {{cloze nucleus}} holds DNA`,
      "journals/2024_03_01.md": `- See ((${uuid}))`,
      "logseq/config.edn": "{}",
    })
    expect(Object.keys(out).sort()).toEqual(["Logseq/Biology/Cells.md", "Logseq/Journal/2024-03-01.md"])
    expect(out["Logseq/Biology/Cells.md"]).toBe(
      '---\ntitle: "Cells"\ntags: ["bio", "exam"]\n---\n\n- Mitochondria >>> ^lq-444455556666\n  - powerhouse of the cell\n- [ ] read chapter 2\n- The {{nucleus}} holds DNA\n',
    )
    expect(out["Logseq/Journal/2024-03-01.md"]).toBe("- See [[Biology/Cells#^lq-444455556666]]\n")
  })

  it("leaves out links in a folder and names in a zip that lead out of it", () => {
    const [source, other] = [fixture({ "a.md": "" }), fixture({ "private.md": "" })]
    symlinkSync(join(other, "private.md"), join(source, "file.md"))
    symlinkSync(other, join(source, "folder"))
    expect([...readSource(source).keys()]).toEqual(["a.md"])
    const zip = join(other, "export.zip")
    writeFileSync(zip, zipSync({ "a.md": new Uint8Array(), "../up.md": new Uint8Array(), "x/../../up.md": new Uint8Array() }))
    expect([...readSource(zip).keys()]).toEqual(["a.md"])
  })

  it("strips Notion ids and rewrites links, properties and databases", () => {
    const id = "0123456789abcdef0123456789abcdef"
    const out = plan("notion", {
      [`Course ${id}.md`]: `# Course\n\nStatus: Active\nTeacher: Dr. Who\n\nSee [Week 1](Course%20${id}/Week%201%20${id.replace("0", "1")}.md) and ![diagram](Course%20${id}/diagram.png).`,
      [`Course ${id}/Week 1 ${id.replace("0", "1")}.md`]: "# Week 1\n\nBack to [Course](../Course%20" + id + ".md)",
      [`Course ${id}/diagram.png`]: "png",
      [`Tasks ${id}.csv`]: 'Name,Done\n"Read, then summarize",Yes\n',
    })
    expect(Object.keys(out).sort()).toEqual(["Notion/Course.md", "Notion/Course/Week 1.md", "Notion/Course/diagram.png", "Notion/Tasks.md"])
    expect(out["Notion/Course.md"]).toBe('---\nstatus: "Active"\nteacher: "Dr. Who"\n---\n# Course\n\nSee [[Week 1]] and ![[diagram.png]].')
    expect(out["Notion/Course/Week 1.md"]).toContain("Back to [[Course]]")
    expect(out["Notion/Tasks.md"]).toContain("| Read, then summarize | Yes |")
  })

  it("copies Markdown byte for byte, dry runs first and never overwrites", async () => {
    const src = fixture({ "a.md": "# A\r\n\r\n- x >> y\r\n", "img/p.png": "\u0000\u0001", ".obsidian/app.json": "{}" })
    const vaultDir = mkdtempSync(join(tmpdir(), "fermate-dst-"))
    dirs.push(vaultDir)
    mkdirSync(join(vaultDir, "Imported"))
    writeFileSync(join(vaultDir, "Imported/a.md"), "mine\n")
    const vault = await Vault.open(vaultDir)
    try {
      const p = IMPORTERS.markdown(readSource(src))
      expect(resolvePlan(vault, p).map((s) => [s.target, s.action])).toEqual([
        ["Imported/a (imported).md", "rename"],
        ["Imported/img/p.png", "write"],
      ])
      expect(readFileSync(join(vaultDir, "Imported/a.md"), "utf8")).toBe("mine\n")
      await applyPlan(vault, p)
      expect(readFileSync(join(vaultDir, "Imported/a.md"), "utf8")).toBe("mine\n")
      expect(readFileSync(join(vaultDir, "Imported/a (imported).md"))).toEqual(readFileSync(join(src, "a.md")))
      expect((await applyPlan(vault, IMPORTERS.markdown(readSource(src)))).written).toEqual([])
    } finally {
      await vault.close()
    }
  })
})
