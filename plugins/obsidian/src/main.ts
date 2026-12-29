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
  type Review,
  type ScheduleOpts,
  assignIds,
  cardRows,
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
  parseLog,
  parseNote,
  preview,
  replay,
  reviewTime,
  scheduleOpts,
} from "@fermate/core"
import { type App, Component, type Events, MarkdownRenderer, MarkdownView, Modal, Notice, Plugin, TFile, debounce } from "obsidian"
import { cardHighlighter, highlightRendered } from "./highlight"

/** Text as the editor has it. */
const inEditor = (text?: string) => text?.replace(/\r\n?/g, "\n")

export default class FermatePlugin extends Plugin {
  cards: CardRow[] = []
  cardByKey = new Map<string, CardRow>()
  courses: Course[] = []
  entries: LogEntry[] = []
  states = new Map<string, CardState>()
  status!: HTMLElement
  private started = 0
  private finished = 0
  private logsRead = ""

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
    this.registerInterval(window.setInterval(() => void this.poll(), 60_000))
  }

  async refresh(): Promise<void> {
    const started = ++this.started
    const cards: Card[] = []
    const courses: Course[] = []
    for (const f of this.app.vault.getMarkdownFiles()) {
      // A sync can delete it meanwhile, and one that cannot be read must not hide all others.
      const text = await this.app.vault.cachedRead(f).catch(() => undefined)
      if (text === undefined) continue
      if (isCourseFile(f.path)) {
        const { frontmatter, title } = parseNote(f.path, text)
        courses.push(courseFromNote(f.path, frontmatter, title))
      }
      if (/>>|<<|<>|::|;;|\{\{/.test(text)) cards.push(...parseCards(f.path, text))
    }
    const logs = await this.logs()
    const logsRead = await this.version(logs)
    const entries = parseLog(...(await Promise.all(logs.map((path) => this.app.vault.adapter.read(path)))))
    // One that started later knows more.
    if (started < this.finished) return
    this.finished = started
    this.logsRead = logsRead
    this.courses = courses
    this.cards = cardRows(cards, courses)
    this.entries = entries
    this.cardByKey = new Map(this.cards.map((c) => [c.key, c]))
    this.states = replay(this.entries, (k) => this.optsFor(k))
    this.render()
  }

  /** On Linux, Obsidian does not report changes in hidden folders. */
  private async poll(): Promise<void> {
    if (await this.hasNewReviews()) await this.refresh()
    else this.render()
  }

  private async logs(): Promise<string[]> {
    const { adapter } = this.app.vault
    const { dir, log } = await this.data()
    const copies = (await adapter.exists(dir)) ? conflictCopies((await adapter.list(dir)).files) : []
    return (await adapter.exists(log)) ? [...copies, log] : copies
  }

  private async version(logs: string[]): Promise<string> {
    const stats = await Promise.all(logs.map((path) => this.app.vault.adapter.stat(path)))
    return logs.map((path, i) => `${path} ${stats[i]?.mtime} ${stats[i]?.size}`).join("\n")
  }

  private async hasNewReviews(): Promise<boolean> {
    return (await this.version(await this.logs())) !== this.logsRead
  }

  /** Obsidian saves what is typed two seconds later. An id that is written before that can end up in the middle of it. */
  saveNotes(path?: string): Promise<void>[] {
    const views = this.app.workspace.getLeavesOfType("markdown").map(({ view }) => view).filter((view) => view instanceof MarkdownView)
    return views.map(async (view) => {
      const { file } = view
      if (!file || (path !== undefined && file.path !== path)) return
      const saved = await this.app.vault.cachedRead(file).catch(() => undefined)
      // Obsidian takes a note from Windows for changed and would give it other line endings.
      if (inEditor(saved) !== inEditor(view.getViewData())) await view.save()
    })
  }

  reps(key: string): number {
    return this.states.get(key)?.card.reps ?? 0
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
    // A crash can leave half a line, which would take this one with it.
    const log = (await adapter.exists(path)) && (await adapter.read(path))
    // Also makes the file. To write it would replace what another program has put there by now.
    await adapter.append(path, log && !log.endsWith("\n") ? `\n${line}` : line)
  }

  /** The id of the card in its note, which another program can have written since the card was shown. */
  private async ensureId(card: CardRow): Promise<string> {
    await Promise.all(this.saveNotes(card.path))
    const file = this.app.vault.getAbstractFileByPath(card.path)
    if (!(file instanceof TFile)) throw new Error(`Missing file ${card.path}`)
    decodeNote(card.path, await this.app.vault.readBinary(file))
    let id: string | undefined
    await this.app.vault.process(file, (src) => {
      const own = parseCards(card.path, src).find((c) => c.tempId === card.tempId)
      id = own?.blockId
      if (!own || id) return src
      let r: ReturnType<typeof assignIds>
      do {
        r = assignIds(card.path, src, [card.tempId])
        id = r.ids.get(card.tempId)
      } while (this.cards.some((c) => c.blockId === id))
      return r.source
    })
    if (!id) throw new Error("The card changed while you were reviewing it")
    return id
  }

  /** Refused if the card has other `reps` than when it was shown, for example after a review in the web app. */
  async grade(card: CardRow, rating: Grade4, ms: number, reps = this.reps(card.key)): Promise<Review> {
    const key = card.blockId ? card.key : `${await this.ensureId(card)}:${card.variant}`
    if (await this.hasNewReviews()) await this.refresh()
    if (this.reps(key) !== reps) throw new Error("This card was already graded elsewhere")
    const ts = reviewTime(this.states.get(key)?.card, new Date()).toISOString()
    const review: Review = { id: newId(), key, rating, ts, ms, src: "obsidian" }
    await this.save(review)
    return review
  }

  async undo(review = lastReview(this.entries)): Promise<string | undefined> {
    if (!review) return undefined
    await this.save({ id: newId("u"), undo: review.id, ts: new Date().toISOString() })
    return review.key
  }

  private async save(entry: LogEntry): Promise<void> {
    await this.log(entry)
    // It counts, whatever happens now.
    await this.refresh().catch((e: Error) => void new Notice(e.message))
  }
}

function interval(due: Date): string {
  const m = Math.max(1, Math.round((due.getTime() - Date.now()) / 60_000))
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

const DOUBLE_TAP = 400
/** A note in a card can take half a second. */
const DRAW_MS = 1000

/** Other plugins draw too, and one of them can fail or never be done. What is there by then is shown. */
const drawn = (parts: Promise<void>[]) => Promise.race([Promise.all(parts.map((part) => part.catch(console.error))), new Promise((r) => setTimeout(r, DRAW_MS))])

class ReviewModal extends Modal {
  private card?: CardRow
  private reps = 0
  private shown = 0
  /** When the answer was drawn. Until then, and once the card has a grade, nothing can grade it. */
  private revealed = 0
  private done: Review[] = []
  private failed = new Set<string>()
  private view = new Component()
  private chain = Promise.resolve()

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
    for (const k of [" ", "Enter"]) {
      this.scope.register([], k, (e) => {
        if (e.repeat) return false
        // Enter on "Again" must not grade "Good".
        if ((e.target as HTMLElement).closest("button")) return true
        if (this.revealed) this.grade(3)
        else this.reveal()
        return false
      })
    }
    for (const k of ["1", "2", "3", "4"]) this.scope.register([], k, (e) => (e.repeat || this.grade(Number(k) as Grade4), false))
    this.scope.register([], "u", (e) => (e.repeat || this.undo(), false))
    this.run(async () => {
      // Obsidian says itself what it cannot save.
      await Promise.allSettled(this.plugin.saveNotes())
      try {
        await this.plugin.refresh()
      } finally {
        await this.next()
      }
    })
  }

  onClose() {
    this.view.unload()
    this.contentEl.empty()
  }

  /** One after the other, so that a key pressed while a grade is saved waits for the next card. */
  private run(action: () => Promise<void>) {
    this.chain = this.chain.then(action).catch((e: Error) => void new Notice(e.message))
  }

  private next(prefer?: string): Promise<void> {
    const queue = this.plugin.queue(this.course)
    this.card = queue.find((c) => c.key === prefer) ?? queue.find((c) => !this.failed.has(c.key)) ?? queue[0]
    this.reps = this.card ? this.plugin.reps(this.card.key) : 0
    this.revealed = 0
    this.shown = Date.now()
    return this.draw(queue.length)
  }

  private reveal() {
    this.run(async () => {
      if (!this.card || this.revealed) return
      await this.draw(this.plugin.queue(this.course).length, true)
      this.revealed = performance.now()
    })
  }

  private async draw(left: number, isAnswer = false) {
    const el = this.contentEl
    el.empty()
    const head = el.createDiv({ cls: "fermate-head" })
    head.createSpan({ text: this.course ? `${APP_NAME} · ${this.course}` : APP_NAME })
    const count = this.done.length
    head.createSpan({ cls: "fermate-muted", text: `${left} left${count ? ` · ${count} reviewed` : ""}` })
    const card = this.card
    if (!card) {
      el.createDiv({ cls: "fermate-done", text: count ? "Session complete" : "Nothing due" })
      return
    }
    el.createDiv({ cls: "fermate-muted fermate-context", text: card.context })
    const q = el.createDiv({ cls: "fermate-row" })
    q.createDiv({ cls: "fermate-label", text: "Question" })
    const front = q.createDiv({ cls: "fermate-front" })
    const a = el.createDiv({ cls: "fermate-row" })
    a.createDiv({ cls: "fermate-label", text: "Answer" })
    const back = a.createDiv({ cls: "fermate-back" })
    const bar = el.createDiv({ cls: "fermate-bar" })
    // With `async`, as it can also throw at once.
    const render = async (markdown: string, to: HTMLElement) => MarkdownRenderer.render(this.app, markdown, to, card.path, this.view)
    await drawn([render(card.front, front), ...(isAnswer ? [render(card.back, back)] : [])])
    if (!isAnswer) {
      bar.createEl("button", { cls: "mod-cta", text: "Show answer (Space)" }).onclick = () => this.reveal()
      return
    }
    const p = preview(this.plugin.states.get(card.key)?.card, new Date(), this.plugin.optsFor(card.key))
    ;["Again", "Hard", "Good", "Easy"].forEach((label, i) => {
      const b = bar.createEl("button", { cls: "fermate-grade" })
      b.createSpan({ text: `${i + 1} ${label}` })
      b.createSpan({ cls: "fermate-muted", text: interval(p[(i + 1) as Grade4]) })
      // The second tap on "Show answer" lands on a grade.
      b.onclick = () => performance.now() - this.revealed > DOUBLE_TAP && this.grade((i + 1) as Grade4)
    })
  }

  private grade(rating: Grade4) {
    const { card, reps } = this
    if (!card || !this.revealed) return
    this.revealed = 0
    const ms = Date.now() - this.shown
    this.run(async () => {
      try {
        this.done.push(await this.plugin.grade(card, rating, ms, reps))
      } catch (e) {
        // It comes last, or a note that cannot be changed would hold up all others.
        this.failed.add(card.key)
        await this.plugin.refresh()
        throw e
      } finally {
        await this.next()
      }
    })
  }

  private undo() {
    this.run(async () => {
      const review = this.done.at(-1)
      if (!review) return
      await this.plugin.undo(review)
      this.done.pop()
      await this.next(review.key)
    })
  }
}
