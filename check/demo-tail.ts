
/* Appended to the helpers of demo.test.ts. */
const EN = "/en/demo"

it("CHECK copies of one address count for both languages", async () => {
  const states: number[] = []
  for (let i = 0; i < LIMITS.each.copiesPerHour + 4; i++) {
    await passed(1000)
    states.push(await (await visit("198.51.100.1", i % 2 ? EN : "/demo")).status("POST", "undo"))
  }
  console.log("copies of one address", states.join())
  expect(states.filter((s) => s === 200)).toHaveLength(LIMITS.each.copiesPerHour)
  expect(states.slice(-4)).toEqual([429, 429, 429, 429])
  expect(copies()).toHaveLength(LIMITS.each.copiesPerHour)
})

it("CHECK the number of all copies and of open ones counts for both languages", async () => {
  for (let i = 0; i < LIMITS.copies; i++) expect(await (await visit(`10.0.1.${i}`, i % 2 ? EN : "/demo")).status("POST", "undo")).toBe(200)
  for (const base of ["/demo", EN]) expect(await (await visit("10.0.9.9", base)).status("POST", "undo"), base).toBe(503)
  expect(copies()).toHaveLength(LIMITS.copies)
}, 120_000)

it("CHECK work of one address in one language is felt in the other", async () => {
  const states: Record<string, number[]> = { de: [], en: [] }
  const [de, en] = [await visit("198.51.100.2"), await visit("198.51.100.2", EN)]
  for (let i = 0; i < 6000; i++) {
    const s = await de.status("GET", "files")
    if (s === 429) break
  }
  states.en.push(await en.status("GET", "files"))
  states.de.push(await de.status("GET", "files"))
  console.log("after much work in German", JSON.stringify(states))
  expect(states).toEqual({ de: [429], en: [429] })
}, 120_000)

it("CHECK a cookie of one language at the address of the other", async () => {
  const de = await visit("198.51.100.3")
  await de.write("Secret.md", "tulip\n")
  const headers = { cookie: `fermate_demo=${de.id}` }
  const files = await (await ask(`${EN}/api/files`, { headers }, "198.51.100.3")).text()
  const page = await ask(`${EN}/note/Secret.md`, { headers }, "198.51.100.3")
  console.log("German id at the English address:", files.includes("Secret.md"), files.includes("Tasks.md"), (await page.text()).slice(0, 60), page.headers.get("set-cookie"))
  expect(copies()).toHaveLength(1)
  // Somebody else has another id and sees nothing of it in either language.
  for (const base of ["/demo", EN]) expect(await (await visit("198.51.100.4", base)).files()).not.toContain("Secret.md")
})

it("CHECK the English copy ends after an hour, and the German one of the same visitor on its own", async () => {
  const [de, en] = [await visit(), await visit(undefined, EN)]
  await en.write("Mine.md", "a\n")
  await passed(30 * MINUTE)
  await de.write("Mein.md", "a\n")
  expect(copies()).toHaveLength(2)
  await passed(30 * MINUTE)
  expect([await en.status("GET", "files"), await de.status("GET", "files")]).toEqual([410, 200])
  await vi.waitFor(() => expect(copies()).toHaveLength(1))
  await passed(30 * MINUTE)
  expect(await de.status("GET", "files")).toBe(410)
  await vi.waitFor(() => expect(copies()).toEqual([]))
})

it("CHECK midnight with both samples, and an English copy from the day before", async () => {
  const en = await visit(undefined, EN)
  await passed(10 * 60 * MINUTE + 59 * MINUTE)
  const late = await visit(undefined, EN)
  await late.write("Mine.md", "a\n")
  await passed(2 * MINUTE)
  expect(await late.files()).toContain("Mine.md")
  expect((await visit(undefined, EN)).id).toBeTruthy()
  expect(await en.status("POST", "undo")).toBe(200)
  await passed(2 * MINUTE)
  await vi.waitFor(() => expect(readdirSync(dir).filter((n) => n.startsWith("sample")).sort()).toEqual(["sample-2026-12-29-en"]))
})

it("CHECK a broken English sample leaves the German demo alone and heals", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  await demo.close()
  rmSync(join(root, "notes/en"), { recursive: true, force: true })
  demo = await createDemo(options)
  expect((await ask("/demo/")).status).toBe(200)
  const states = []
  for (let i = 0; i < 3; i++) states.push([(await ask(`${EN}/`)).status, (await ask(`${EN}/api/files`)).status, await (await ask(`${EN}/api/files`)).text()])
  console.log("without English notes", JSON.stringify(states), readdirSync(dir).join())
  expect(await (await visit()).status("POST", "undo")).toBe(200)
  mkdirSync(join(root, "notes/en"), { recursive: true })
  writeFileSync(join(root, "notes/en/New.md"), "- a >> b\n")
  expect((await ask(`${EN}/`)).status).toBe(200)
})

it("CHECK stopping while the English sample is being made", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const first = ask(`${EN}/`)
  await demo.close()
  await first.catch(() => {})
  await new Promise((go) => setImmediate(go))
  console.log("after the end", existsSync(dir) ? readdirSync(dir).join() : "nothing left")
  demo = await createDemo(options)
})

it("CHECK addresses with dots, capitals and escapes", async () => {
  vi.useRealTimers()
  const { server, close } = await startDemo({ ...options, dir: join(root, "raw"), port: 0 })
  const { port } = server.address() as AddressInfo
  const raw = (path: string) =>
    new Promise<string>((go) => {
      const s = connect(port, "127.0.0.1", () => s.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`))
      let text = ""
      s.on("data", (d) => (text += d.toString())).on("close", () => go(text)).on("error", () => go(text))
    })
  for (const path of ["/en/demo", "/en/demo/", "/en/demo/../", "/en/demo/../demo/", "/en/demo/%2e%2e/", "/en/demo/..%2f..%2findex.html", "/en/demo/..%2f..%2f..%2fnotes%2fde%2fInbox.md", "/en/demo/site/en.html", "/en/demo/%2e%2e%2fsite%2findex.html", "/en//demo/", "/en/demo//api/files", "/en/demo/api/../../../demo/api/files", "/EN/demo/", "/en/demos/", "/en/demox", "/en/", "/en/api/files", "/en/demo/api/none", "/en/demo/%ff", "/demo/en/demo/", "/en/demo?x=1", "/demo/../en/demo/note/Tasks.md"]) {
    const answer = await raw(path)
    const cookie = /fermate_demo=[^;]*;.*?Path=([^;]*)/i.exec(answer)?.[1]
    console.log(`${path.padEnd(52)} ${answer.split("\r\n")[0].slice(9)}  ${/^location: .*$/im.exec(answer)?.[0] ?? ""} ${/data-demo="\w+"/.exec(answer)?.[0] ?? ""} ${cookie ? `cookie ${cookie}` : ""}`)
    expect(answer, path).not.toMatch(/root:|ENOENT|node_modules/)
  }
  server.close()
  await close()
})
