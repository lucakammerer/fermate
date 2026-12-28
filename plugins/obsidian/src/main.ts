import {
  APP_NAME,
  type Card,
  type CardRow,
  type CardState,
  type Course,
  type Grade4,
  type LogEntry,
  DATA_DIRS,
  REVIEW_LOG,
  type ScheduleOpts,
  assignIds,
  conflictCopies,
  dataDir,
  courseFromNote,
  courseOf,
  decodeNote,
  dueQueue,
  isCourseFile,
  isReviewLog,
  lastReview,
  newId,
  parseCards,
  parseFrontmatter,
  parseLog,
  preview,
  replay,
  reviewTime,
  scheduleOpts,
} from "@fermate/core"
import { type App, Component, type Events, MarkdownRenderer, Modal, Notice, Plugin, TFile, debounce } from "obsidian"
import { cardHighlighter, highlightRendered } from "./highlight"

export default class FermatePlugin extends Plugin {
  cards: CardRow[] = []
  cardByKey = new Map<string, CardRow>()
  courses: Course[] = []
  entries: LogEntry[] = []
  states = new Map<string, CardState>()
  status!: HTMLElement

  async onload() {
    this.status = this.addStatusBarItem()
    this.status.addClass("fermate-status")
    this.status.onClickEvent(() => this.openReview())
    this.addRibbonIcon("layers", "Review due cards", () => this.openReview())
    this.addCommand({ id: "review", name: "Review due cards", callback: () => this.openReview() })
    this.addCommand({
      id: "review-course",
      name: "Review cards of the current course",
      callback: () => {
        const file = this.app.workspace.getActiveFile()
        this.openReview(file ? courseOf(file.path, this.courses)?.id : undefined)
      },
    })
    this.registerEditorExtension(cardHighlighter)
    this.registerMarkdownPostProcessor((el) => highlightRendered(el))

    const refresh = debounce(() => void this.refresh(), 400, true)
    this.app.workspace.onLayoutReady(() => {
      void this.refresh()
      this.registerEvent(this.app.vault.on("modify", refresh))
      this.registerEvent(this.app.vault.on("create", refresh))
      this.registerEvent(this.app.vault.on("delete", refresh))
      this.registerEvent(this.app.vault.on("rename", refresh))
      this.registerEvent((this.app.vault as Events).on("raw", (p: unknown) => typeof p === "string" && isReviewLog(p) && refresh()))
    })
    this.registerInterval(window.setInterval(() => this.render(), 60_000))
  }

  async refresh(): Promise<void> {
    const files = this.app.vault.getMarkdownFiles()
    const cards: Card[] = []
    const courses: Course[] = []
    for (const f of files) {
      const text = await this.app.vault.cachedRead(f)
      if (isCourseFile(f.path)) {
        const fm = text.startsWith("---") ? parseFrontmatter(text.slice(0, text.indexOf("\n---", 3) + 4)) : {}
        const h1 = /^# (.+)$/m.exec(text)?.[1]
        courses.push(courseFromNote(f.path, fm, typeof fm.title === "string" ? fm.title : (h1 ?? "course")))
      }
      if (/>>|<<|<>|::|;;|\{\{/.test(text)) cards.push(...parseCards(f.path, text))
    }
    this.courses = courses
    this.cards = cards.map((c) => ({ ...c, course: courseOf(c.path, courses)?.id }))
    const adapter = this.app.vault.adapter
    const { dir, log } = await this.data()
    const logs = (await adapter.exists(dir)) ? conflictCopies((await adapter.list(dir)).files) : []
    if (await adapter.exists(log)) logs.push(log)
    this.entries = parseLog(...(await Promise.all(logs.map((path) => adapter.read(path)))))
    // A copied note has the same ids, the first one counts.
    this.cardByKey = new Map(this.cards.map((c) => [c.key, c] as const).reverse())
    this.states = replay(this.entries, (k) => this.optsFor(k))
    this.render()
  }

  optsFor(key: string): ScheduleOpts {
    const card = this.cardByKey.get(key)
    return scheduleOpts(this.courses.find((c) => c.id === card?.course))
  }

  queue(course?: string): CardRow[] {
    return dueQueue(this.cards, this.states, this.courses, new Date(), course)
  }

  render(): void {
    const n = this.queue().length
    this.status.setText(`${n} due`)
    this.status.toggleClass("fermate-has-due", n > 0)
    this.status.setAttr("aria-label", `${APP_NAME}: review due cards`)
  }

  openReview(course?: string): void {
    new ReviewModal(this.app, this, course).open()
  }

  private async data(): Promise<{ dir: string; log: string }> {
    const { adapter } = this.app.vault
    const found = await Promise.all(DATA_DIRS.map((dir) => adapter.exists(dir)))
    const dir = dataDir((dir) => found[DATA_DIRS.findIndex((x) => x === dir)])
    return { dir, log: `${dir}/${REVIEW_LOG}` }
  }

  async log(entry: LogEntry): Promise<void> {
    const adapter = this.app.vault.adapter
    const { dir, log: path } = await this.data()
    if (!(await adapter.exists(dir))) await adapter.mkdir(dir)
    const line = `${JSON.stringify(entry)}\n`
    if (!(await adapter.exists(path))) return adapter.write(path, line)
    // A crash can leave half a line, which would take this one with it.
    const log = await adapter.read(path)
    await adapter.append(path, log && !log.endsWith("\n") ? `\n${line}` : line)
  }

  async grade(card: CardRow, rating: Grade4, ms: number): Promise<void> {
    let key = card.key
    if (!card.blockId) {
      const file = this.app.vault.getAbstractFileByPath(card.path)
      if (!(file instanceof TFile)) throw new Error(`Missing file ${card.path}`)
      decodeNote(card.path, await this.app.vault.readBinary(file))
      let id: string | undefined
      await this.app.vault.process(file, (src) => {
        const r = assignIds(card.path, src, [card.tempId])
        id = r.ids.get(card.tempId)
        return r.source
      })
      if (!id) throw new Error("The card changed while you were reviewing it")
      key = `${id}:${card.variant}`
    }
    const ts = reviewTime(this.states.get(key)?.card, new Date()).toISOString()
    await this.log({ id: newId(), key, rating, ts, ms, src: "obsidian" })
    await this.refresh()
  }

  async undo(): Promise<string | undefined> {
    const last = lastReview(this.entries)
    if (!last) return undefined
    await this.log({ id: newId("u"), undo: last.id, ts: new Date().toISOString() })
    await this.refresh()
    return last.key
  }
}

function interval(due: Date): string {
  const m = Math.max(1, Math.round((due.getTime() - Date.now()) / 60_000))
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

class ReviewModal extends Modal {
  private revealed = false
  private shown = Date.now()
  private card?: CardRow
  private count = 0
  private view = new Component()

  constructor(
    app: App,
    private plugin: FermatePlugin,
    private course?: string,
  ) {
    super(app)
  }

  onOpen() {
    this.modalEl.addClass("fermate-modal")
    this.view.load()
    this.scope.register([], " ", () => (this.revealed ? void this.grade(3) : this.reveal(), false))
    this.scope.register([], "Enter", () => (this.revealed ? void this.grade(3) : this.reveal(), false))
    for (const k of ["1", "2", "3", "4"]) this.scope.register([], k, () => (this.revealed && void this.grade(Number(k) as Grade4), false))
    this.scope.register([], "u", () => (void this.undo(), false))
    this.next()
  }

  onClose() {
    this.view.unload()
    this.contentEl.empty()
  }

  private next(prefer?: string) {
    const queue = this.plugin.queue(this.course)
    this.card = (prefer && queue.find((c) => c.key === prefer)) || queue[0]
    this.revealed = false
    this.shown = Date.now()
    void this.draw(queue.length)
  }

  private reveal() {
    this.revealed = true
    void this.draw(this.plugin.queue(this.course).length)
  }

  private async draw(left: number) {
    const el = this.contentEl
    el.empty()
    const head = el.createDiv({ cls: "fermate-head" })
    head.createSpan({ text: this.course ? `${APP_NAME} · ${this.course}` : APP_NAME })
    head.createSpan({ cls: "fermate-muted", text: `${left} left${this.count ? ` · ${this.count} reviewed` : ""}` })
    const card = this.card
    if (!card) {
      el.createDiv({ cls: "fermate-done", text: this.count ? "Session complete" : "Nothing due" })
      return
    }
    el.createDiv({ cls: "fermate-muted fermate-context", text: card.context })
    const q = el.createDiv({ cls: "fermate-row" })
    q.createDiv({ cls: "fermate-label", text: "Question" })
    await MarkdownRenderer.render(this.app, card.front, q.createDiv({ cls: "fermate-front" }), card.path, this.view)
    const a = el.createDiv({ cls: "fermate-row" })
    a.createDiv({ cls: "fermate-label", text: "Answer" })
    const back = a.createDiv({ cls: "fermate-back" })
    const bar = el.createDiv({ cls: "fermate-bar" })
    if (!this.revealed) {
      bar.createEl("button", { cls: "mod-cta", text: "Show answer (Space)" }).onclick = () => this.reveal()
      return
    }
    await MarkdownRenderer.render(this.app, card.back, back, card.path, this.view)
    const p = preview(this.plugin.states.get(card.key)?.card, new Date(), this.plugin.optsFor(card.key))
    ;["Again", "Hard", "Good", "Easy"].forEach((label, i) => {
      const b = bar.createEl("button", { cls: "fermate-grade" })
      b.createSpan({ text: `${i + 1} ${label}` })
      b.createSpan({ cls: "fermate-muted", text: interval(p[(i + 1) as Grade4]) })
      b.onclick = () => void this.grade((i + 1) as Grade4)
    })
  }

  private async grade(rating: Grade4) {
    if (!this.card) return
    try {
      await this.plugin.grade(this.card, rating, Date.now() - this.shown)
      this.count++
      this.next()
    } catch (e) {
      new Notice((e as Error).message)
    }
  }

  private async undo() {
    const key = await this.plugin.undo()
    if (!key) return
    this.count = Math.max(0, this.count - 1)
    this.next(key)
  }
}
