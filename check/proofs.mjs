/** node proofs.mjs <tree> <ts|rust> <name> */
import { spawn } from "node:child_process"
import fs, { closeSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { hold, missing, node, reviews, say, serve, sleep, stop, vaultWith } from "./common.mjs"

const [tree, kind, name] = process.argv.slice(2)
const label = basename(resolve(tree))
const tag = `${name} ${label} ${kind}:`
const result = (...a) => say("RESULT", tag, ...a)
const temporary = async (folder, until) => {
  let isOver = false
  void until.finally(() => (isOver = true)).catch(() => {})
  while (!isOver) {
    try {
      if (readdirSync(folder).some((f) => f.endsWith(".tmp"))) return performance.now()
    } catch {}
    await new Promise((r) => setImmediate(r))
  }
  return performance.now()
}

const proofs = {
  /** An answer whose request timed out, and then "undo" or another grade, while another program writes. */
  async undo() {
    for (const [what, wait, card] of [["new card, lock held", 1500, "- Nucleus >> DNA\n"], ["card with id, lock held", 1500, "- Nucleus >> DNA ^g-aaaaaa\n"], ["new card, nobody else", 0, "- Nucleus >> DNA\n"]]) {
      const dir = vaultWith({ "a.md": card })
      const s = await serve(kind, tree, dir)
      const [due] = (await s.ask("GET", "/api/due")).data
      const held = wait ? await hold(dir, wait) : undefined
      const answer = { key: due.key, rating: 1, id: "wrong", reps: 0 }
      // The app gives up after 20 seconds.
      const first = s.ask("POST", "/api/grade", answer, { signal: AbortSignal.timeout(300) }).then((r) => r.status, () => "timed out")
      await sleep(400)
      const undo = await s.ask("POST", "/api/undo", { id: "wrong" })
      const again = await s.ask("POST", "/api/grade", { ...answer, id: "right", rating: 3 })
      await first
      await held?.done
      await sleep(500)
      const log = reviews(dir)
      const undone = new Set(log.map((e) => e.undo))
      result(what, "| grade", await first, "| undo", undo.status, undo.data.card ? "card" : "null", "| second grade", again.status, "| counts", log.filter((e) => e.key && !undone.has(e.id)).map((e) => `${e.id}:${e.rating}`))
      await stop(s)
    }
  },
  /** Undo without an id takes the last review, which is another one. */
  async undolast() {
    const dir = vaultWith({ "a.md": "- Old >> card ^g-aaaaaa\n- Nucleus >> DNA\n" })
    const s = await serve(kind, tree, dir)
    const cards = (await s.ask("GET", "/api/due")).data
    await s.ask("POST", "/api/grade", { key: "g-aaaaaa:f", rating: 3, id: "old" })
    const held = await hold(dir, 1000)
    const grade = s.ask("POST", "/api/grade", { key: cards.find((c) => c.key.startsWith("h-")).key, rating: 1, id: "last" })
    await sleep(200)
    await s.ask("POST", "/api/undo", {})
    await grade
    await held.done
    result("undone is", reviews(dir).flatMap((e) => e.undo ?? []), "and should be last")
    await stop(s)
  },
  /** Another program puts a file of the same name there while Fermate still writes its own. */
  async attachment() {
    for (const size of [200_000, 5_000_000, 60_000_000]) {
      let lost = 0
      const windows = []
      const dir = vaultWith({ "a.md": "# A\n", "Attachments/other.txt": "x" })
      const s = await serve(kind, tree, dir)
      const rounds = size > 1e7 ? 4 : 15
      for (let i = 0; i < rounds; i++) {
        const file = join(dir, `Attachments/scan${i}.pdf`)
        const upload = s.ask("POST", `/api/upload?name=scan${i}.pdf`, new Uint8Array(size))
        const start = await temporary(join(dir, "Attachments"), upload)
        try {
          writeFileSync(file, `theirs ${i}`, { flag: "wx" })
        } catch {
          continue
        }
        await upload
        windows.push(performance.now() - start)
        const found = readdirSync(join(dir, "Attachments")).some((f) => statSync(join(dir, "Attachments", f)).size < 100 && readFileSync(join(dir, "Attachments", f), "utf8") === `theirs ${i}`)
        if (!found) lost++
      }
      result(`${size / 1e6} MB: ${lost} of ${windows.length} files of the other program lost, the upload was open for`, Math.round(windows.sort((a, b) => a - b)[windows.length >> 1]), "ms")
      await stop(s)
    }
  },
  async import() {
    const dir = vaultWith({ "a.md": "# A\n", "Imported/x.md": "x\n" })
    const source = vaultWith({ "book.md": `# Book\n${"- a long line of the book\n".repeat(400_000)}` })
    const p = spawn(process.execPath, ["--import", "tsx", "packages/cli/src/main.ts", "import", "markdown", source, "--apply", "--into", "Imported", "--vault", dir], { cwd: resolve(tree), stdio: "inherit" })
    const done = new Promise((r) => p.once("close", r))
    await temporary(join(dir, "Imported"), done)
    writeFileSync(join(dir, "Imported/book.md"), "- theirs\n", { flag: "wx" })
    await done
    result("note of the other program lost", missing(dir, ["- theirs"]).length === 1, readdirSync(join(dir, "Imported")))
  },
  /** A program that changes a note without a break. */
  async busy() {
    for (const pause of [30, 8, 3, 0]) {
      const dir = vaultWith({ "log.md": "# Log\n", "a.md": "# A\n" })
      const log = `${dir}.log`
      writeFileSync(log, "")
      const s = await serve(kind, tree, dir)
      const p = node("outside.mjs", ["append", dir, log, pause, "log.md"])
      await p.says("running")
      await sleep(300)
      let reads = 0
      let open = true
      const limit = AbortSignal.timeout(15_000)
      const append = s.ask("POST", "/api/append", { path: "log.md", markdown: "- mine" }, { signal: limit }).then((r) => `${r.status} after ${r.ms} ms`, () => "no answer in 15 s")
      append.then(() => (open = false))
      while (open) {
        const r = await s.ask("GET", "/api/files", undefined, { signal: AbortSignal.timeout(15_000) }).catch(() => ({ ms: 15_000 }))
        reads = Math.max(reads, r.ms)
        await sleep(20)
      }
      const answer = await append
      p.stdin.write("stop")
      await p.done
      await sleep(1500)
      const out = readFileSync(log, "utf8").split("\n").filter(Boolean)
      result(`writes every 0 to ${pause} ms (${out.length}): append ${answer}, slowest page meanwhile ${reads} ms, lines outside lost ${missing(dir, out).length}`)
      await stop(s, "SIGKILL")
    }
  },
  /** A large note, or one with many links, that another program changes at a steady pace. */
  async large() {
    const many = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`N/note ${i}.md`, `# ${i}\n`]))
    const cases = [
      ["append to a note of 1 MB", { "log.md": "- a line of the note\n".repeat(50_000) }, "POST", "/api/append", { path: "log.md", markdown: "- mine" }],
      ["append to a note of 5 MB", { "log.md": "- a line of the note\n".repeat(250_000) }, "POST", "/api/append", { path: "log.md", markdown: "- mine" }],
      ["rename a note that one with 2000 links has", { ...many, "log.md": Array.from({ length: 2000 }, (_, i) => `- [[note ${i}]]\n`).join("") }, "POST", "/api/rename", { from: "N/note 7.md", to: "N/other.md" }],
    ]
    for (const [what, files, method, path, body] of cases) {
      for (const pause of (process.env.PAUSES ?? "0 500 100 50 20").split(" ").map(Number)) {
        const dir = vaultWith(files)
        const log = `${dir}.log`
        writeFileSync(log, "")
        const s = await serve(kind, tree, dir)
        const p = pause ? node("outside.mjs", ["append", dir, log, `=${pause}`, "log.md"]) : undefined
        await p?.says("running")
        await sleep(700)
        const answer = s.ask(method, path, body, { signal: AbortSignal.timeout(20_000) }).then((r) => `${r.status} after ${r.ms} ms`, () => "no answer in 20 s")
        await sleep(5)
        const page = await s.ask("GET", "/api/files", undefined, { signal: AbortSignal.timeout(20_000) }).then((r) => `${r.ms} ms`, () => "no answer in 20 s")
        const said = await answer
        p?.stdin.write("stop")
        await p?.done
        await sleep(1500)
        const out = readFileSync(log, "utf8").split("\n").filter(Boolean)
        result(`${what}, ${pause ? `written every ${pause} ms` : "nobody else writes"}: ${said}, a page meanwhile ${page}, lines outside lost ${missing(dir, out).length} of ${out.length}`)
        await stop(s, "SIGKILL")
        rmSync(dir, { recursive: true, force: true })
      }
    }
  },
  /** The app sends an answer and a save again when it got no reply. */
  async again() {
    const dir = vaultWith({ "a.md": "- Nucleus >> DNA\n", "b.md": "# B\n" })
    const s = await serve(kind, tree, dir)
    const [due] = (await s.ask("GET", "/api/due")).data
    const { hash } = (await s.ask("GET", "/api/file?path=b.md")).data
    const held = await hold(dir, 1500)
    const send = (n) => [
      s.ask("POST", "/api/grade", { key: due.key, rating: 3, id: "same", reps: 0 }),
      s.ask("PUT", "/api/file", { path: "b.md", content: "# B\n- typed\n", baseHash: hash, save: { page: "p", n: 1 } }),
    ].map((r) => r.then((x) => `${x.status}${x.data.arrived ? " arrived" : ""}`))
    const first = send()
    await sleep(200)
    const all = await Promise.all([...first, ...send()])
    await held.done
    result("grade, save, grade, save:", all, "in the log", reviews(dir).length, "ids in the note", (readFileSync(join(dir, "a.md"), "utf8").match(/\^g-/g) ?? []).length, JSON.stringify(readFileSync(join(dir, "b.md"), "utf8")))
    await stop(s)
  },
  /** "u" in the terminal, after another program added a review. The two steps are those of packages/cli/src/review.ts. */
  async cliundo() {
    const { core } = await import("./common.mjs")
    const { Vault } = await core(tree)
    const dir = vaultWith({ "a.md": "- One >> 1 ^g-aaaaaa\n- Two >> 2 ^g-bbbbbb\n" })
    const [terminal, app] = [await Vault.open(dir), await Vault.open(dir)]
    await terminal.grade("g-aaaaaa:f", 3, { id: "terminal" })
    await app.grade("g-bbbbbb:f", 3, { id: "app" })
    const last = terminal.reviewEntries().at(-1)
    if (last.id === "terminal") await terminal.undo()
    result("the terminal takes back", reviews(dir).flatMap((e) => e.undo ?? []), "and should take back terminal")
    for (const v of [terminal, app]) await v.close()
  },
  /** Requests for the same note that arrive one after the other while the lock is held. */
  async order() {
    const at = "path=a.md"
    const steps = {
      save: (s, hash) => s.ask("PUT", "/api/file", { path: "a.md", content: "# A\n- typed\n", baseHash: hash }),
      trash: (s) => s.ask("DELETE", `/api/file?${at}`),
      rename: (s) => s.ask("POST", "/api/rename", { from: "a.md", to: "b.md" }),
      append: (s) => s.ask("POST", "/api/append", { path: "a.md", markdown: "- added" }),
      grade: async (s) => s.ask("POST", "/api/grade", { key: (await s.ask("GET", "/api/due")).data[0].key, rating: 3, id: "x", reps: 0 }),
    }
    for (const names of [["save", "trash"], ["trash", "save"], ["rename", "save"], ["save", "rename"], ["rename", "append"], ["grade", "trash"], ["grade", "rename"], ["grade", "save"], ["rename", "grade"]]) {
      const dir = vaultWith({ "a.md": "# A\n- Nucleus >> DNA\n" })
      const s = await serve(kind, tree, dir)
      const { hash } = (await s.ask("GET", `/api/file?${at}`)).data
      const held = await hold(dir, 700)
      const all = []
      for (const n of names) {
        all.push(steps[n](s, hash))
        await sleep(150)
      }
      const statuses = (await Promise.all(all)).map((r) => r.status)
      await held.done
      const { allFiles } = await import("./common.mjs")
      const notes = Object.fromEntries(allFiles(dir).map((p) => [p, readFileSync(join(dir, p), "utf8").replace(/g-\w{6}/, "g-id")]))
      result(names.join(", then "), statuses, notes, "reviews", reviews(dir).length)
      await stop(s, "SIGKILL")
    }
  },
  /** Another program makes a file with the new name right when a note gets it. */
  async target() {
    const { core } = await import("./common.mjs")
    const { Vault } = await core(tree)
    const dir = vaultWith({ "x.md": "x\n" })
    const v = await Vault.open(dir)
    const p = node("taker.mjs", [dir])
    await p.says("running")
    let refused = 0
    for (let i = 0; i < 2500; i++) {
      await v.write(`s${i}.md`, `- ours ${i}\n`, null)
      await v.rename(`s${i}.md`, `t${i}.md`).catch(() => refused++)
      await new Promise((r) => setTimeout(r, 1))
    }
    p.stdin.write("stop")
    await p.done
    const taken = p.text.split("\n").filter((l) => l.startsWith("- theirs"))
    const ours = Array.from({ length: 2500 }, (_, i) => `- ours ${i}`)
    result(`2500 renames, ${refused} refused, ${taken.length} files made by the other program, ${missing(dir, taken).length} of them lost, ${missing(dir, ours).length} of ours lost`)
    await v.close()
  },
  /** The server is told to stop while a write waits. */
  async stopping() {
    const dir = vaultWith({ "a.md": "# A\n" })
    const s = await serve(kind, tree, dir)
    const held = await hold(dir, 5000)
    const answers = [1, 2, 3].map((i) => s.ask("POST", "/api/append", { path: "a.md", markdown: `- line ${i}` }).then((r) => r.status, () => "no answer"))
    await sleep(500)
    const start = performance.now()
    await stop(s)
    const took = Math.round(performance.now() - start)
    await held.done
    result(`answers ${await Promise.all(answers)}, ended after ${took} ms with ${s.exit}, lines not there ${missing(dir, ["- line 1", "- line 2", "- line 3"]).length}`, s.log.split("\n").slice(1, 4))
  },
  /** `.fermate` is deleted while a server runs, and another program starts after that. */
  async nolock() {
    for (const isDeleted of [false, true]) {
      const dir = vaultWith({ "a.md": "# A\n", "b.md": "- Nucleus >> DNA ^g-aaaaaa\n" })
      const a = await serve(kind, tree, dir)
      if (isDeleted) {
        rmSync(join(dir, ".fermate"), { recursive: true })
        say("first write after that", (await a.ask("POST", "/api/append", { path: "a.md", markdown: "- first" })).status, (await a.ask("GET", "/api/search?q=first")).status)
      }
      const b = await serve(kind, tree, dir)
      const held = await hold(dir, 1500)
      const waits = await Promise.all([a, b].map((s) => s.ask("POST", "/api/append", { path: "a.md", markdown: `- wait ${s.url}` }).then((r) => r.ms)))
      await held.done
      const lines = []
      const bad = {}
      const end = performance.now() + 15_000
      let n = 0
      let twice = 0
      await Promise.all([a, b, a, b, a, b].map(async (s) => {
        while (performance.now() < end) {
          const line = `- line ${++n}`
          const r = await s.ask("POST", "/api/append", { path: `a${n % 3}.md`, markdown: line })
          if (r.status === 200) lines.push(line)
          else bad[JSON.stringify(r.data).slice(0, 100)] = r.status
        }
      }))
      for (let i = 0; i < 40; i++) {
        const [{ reps = 0 } = {}] = (await a.ask("GET", "/api/cards?path=b.md")).data
        const both = await Promise.all([a, b].map((s, k) => s.ask("POST", "/api/grade", { key: "g-aaaaaa:f", rating: 3, reps, id: `r${i}-${k}` })))
        if (both.every((r) => r.status === 200)) twice++
        await sleep(150)
      }
      result(isDeleted ? "deleted" : "kept", `| waits for the lock in ms ${waits} of 1500 | ${lines.length} lines confirmed, ${missing(dir, lines).length} lost | one card graded by both ${twice} of 40 | errors`, bad)
      say(a.log.slice(0, 600))
      await stop(a)
      await stop(b)
    }
  },
  /** Another Fermate program has the lock for longer than anyone waits. */
  async long() {
    const dir = vaultWith({ "a.md": "# A\n" })
    const s = await serve(kind, tree, dir)
    const start = performance.now()
    const at = () => Math.round((performance.now() - start) / 1000)
    const held = await hold(dir, 150_000)
    writeFileSync(join(dir, "new.md"), "- new\n")
    await sleep(1500)
    const writes = [1, 2, 3].map(async (i) => {
      const r = await s.ask("POST", "/api/append", { path: "a.md", markdown: `- line ${i}` }, { signal: AbortSignal.timeout(280_000) }).catch((e) => ({ status: String(e) }))
      say(`${tag} write ${i} answered ${r.status} after ${at()} s`, r.data ?? "")
    })
    let slowest = 0
    let pages = 0
    const until = performance.now() + 100_000
    while (performance.now() < until) {
      const r = await s.ask("GET", "/api/files", undefined, { signal: AbortSignal.timeout(100_000) }).catch(() => ({ ms: 100_000 }))
      slowest = Math.max(slowest, r.ms)
      pages++
      await sleep(500)
    }
    result(`while the lock was held: ${pages} pages, slowest ${slowest} ms`)
    await Promise.all(writes)
    await held.done
    await sleep(5000)
    const files = (await s.ask("GET", "/api/files")).data.map((f) => f.path)
    result(`all writes answered after ${at()} s, the lock was free after 150. The note that came meanwhile is shown: ${files.includes("new.md")}. Lines missing: ${missing(dir, ["- line 1", "- line 2", "- line 3"]).length}`)
    say(s.log.slice(0, 800))
    await stop(s)
  },
  /** Many requests wait for the lock. */
  async many() {
    const dir = vaultWith({ "a.md": "# A\n" })
    const s = await serve(kind, tree, dir)
    const held = await hold(dir, 10_000)
    const writes = Array.from({ length: 700 }, (_, i) => s.ask("POST", "/api/append", { path: "a.md", markdown: `- line ${i}` }).then((r) => r.status, (e) => String(e.cause ?? e)))
    await sleep(3000)
    const page = await s.ask("GET", "/api/files")
    const statuses = {}
    for (const w of await Promise.all(writes)) statuses[w] = (statuses[w] ?? 0) + 1
    await held.done
    const wanted = Array.from({ length: 700 }, (_, i) => `- line ${i}`)
    result(`700 writes wait, a page takes ${page.ms} ms. Answers`, statuses, `lines missing ${missing(dir, wanted).length}`)
    await stop(s)
  },
  /** A program writes a note in two parts, like a copy over a slow network. */
  async parts() {
    for (const [what, method, path, body] of [["append", "POST", "/api/append", { path: "a.md", markdown: "- mine" }], ["exam date", "PATCH", "/api/courses", { path: "a.md", exam: "2027-02-01" }]]) {
      const dir = vaultWith({ "a.md": "# Old\n" })
      const s = await serve(kind, tree, dir)
      const fd = openSync(join(dir, "a.md"), "w")
      writeSync(fd, "# New\n- first half\n")
      await sleep(100)
      const r = await s.ask(method, path, body)
      writeSync(fd, "- second half\n")
      closeSync(fd)
      await sleep(500)
      result(`${what} ${r.status}, lost of the other program:`, missing(dir, ["- first half", "- second half"]))
      await stop(s)
    }
  },
  /** The trash is another file system. FOLDER is mounted by the workflow. */
  async mounted() {
    for (const size of [2_000, 5_000_000]) {
      const dir = resolve(process.env.FOLDER)
      const s = await serve(kind, tree, dir)
      let lost = 0
      let hit = 0
      for (let i = 0; i < 10; i++) {
        const [note, own] = [join(dir, `n${size}-${i}.md`), `- theirs ${size} ${i}`]
        writeFileSync(note, "- old line\n".repeat(size / 11))
        await sleep(300)
        const gone = s.ask("DELETE", `/api/file?path=n${size}-${i}.md`)
        await temporary(join(dir, ".trash"), gone)
        try {
          const fd = openSync(note, fs.constants.O_WRONLY | fs.constants.O_APPEND)
          writeSync(fd, `${own}\n`)
          closeSync(fd)
          hit++
          await gone
          if (missing(dir, [own]).length) lost++
        } catch {}
        await gone
      }
      result(`${size} bytes: ${hit} saves of the other program during the move, ${lost} notes without that line`)
      await stop(s)
    }
  },
  /** Many programs open the vault at once. */
  async open() {
    const dir = vaultWith({ "a.md": "# A\n", ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`N/n${i}.md`, "- q >> a\n"])) })
    const all = Array.from({ length: 12 }, (_, i) => node("opener.mjs", [resolve(tree), dir, i]))
    const codes = await Promise.all(all.map((p) => p.done))
    const lines = all.flatMap((p) => p.text.split("\n").filter((l) => l.startsWith("- ")))
    result(`12 programs open it 15 times each: exits ${codes}, ${lines.length} of 180 lines confirmed, ${missing(dir, lines).length} lost`)
    say(all.flatMap((p) => p.text.split("\n").filter((l) => l && !l.startsWith("- "))).slice(0, 5).join("\n"))
  },
  /** Two Anki syncs at once with a note that was made in Anki. */
  async anki() {
    const { core } = await import("./common.mjs")
    const { Vault } = await core(tree)
    const { pathToFileURL } = await import("node:url")
    const at = (p) => import(pathToFileURL(resolve(tree, p)).href)
    const [{ AnkiConnect, syncAnki }, { MockAnki }] = [await at("packages/anki/src/connect.ts"), await at("packages/anki/src/mock.ts")]
    const dir = vaultWith({ "a.md": "- Nucleus >> DNA ^g-aaaaaa\n" })
    const mock = new MockAnki()
    const url = await mock.listen()
    for (let i = 0; i < 5; i++) mock.addNote("Basic", "Fermate", { Front: `front ${i}`, Back: `back ${i}` })
    const vaults = [await Vault.open(dir), await Vault.open(dir)]
    const all = await Promise.allSettled(vaults.map((v) => syncAnki(v, { client: new AnkiConnect(url) })))
    const inbox = readFileSync(join(dir, "Anki Inbox.md"), "utf8")
    result(all.map((r) => r.status), `headings ${inbox.split("# Anki Inbox").length - 1}, lines for 5 notes ${inbox.split("\n").filter((l) => l.startsWith("- front")).length}, notes in Anki ${mock.notes.size} of 6`)
    for (const v of vaults) await v.close()
    mock.close()
  },
}
await proofs[name]()
process.exit(0)
