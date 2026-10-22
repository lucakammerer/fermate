import "./pdf.css"
import { BookmarkPlus, Layers } from "lucide-react"
import * as pdfjs from "pdfjs-dist"
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url"
import { useEffect, useRef, useState } from "react"
import { Link, useSearchParams } from "wouter"
import { api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { notePath } from "../lib/vault"

pdfjs.GlobalWorkerOptions.workerSrc = worker

interface Selection {
  text: string
  page: number
  x: number
  y: number
}

interface Highlight {
  page: number
  text: string
  line: number
}

function parseHighlights(md: string): Highlight[] {
  const out: Highlight[] = []
  md.split(/\r?\n/).forEach((l, i) => {
    const m = /#page=(\d+)/.exec(l)
    if (!m) return
    const own = l.replace(/\[\[[^\]]*\]\]/g, "").replace(/\s\^[\w-]+\s*$/, "").replace(/^\s*[-*]\s+/, "").trim()
    const text = own || md.split(/\r?\n/)[i - 1]?.replace(/^\s*[-*]\s+/, "").replace(/\s\^[\w-]+\s*$/, "").trim() || ""
    out.push({ page: Number(m[1]), text, line: own ? i : i - 1 })
  })
  return out
}

export default function Pdf({ path }: { path: string }) {
  const { t } = useI18n()
  const [params] = useSearchParams()
  const host = useRef<HTMLDivElement>(null)
  const [pages, setPages] = useState(0)
  const [sel, setSel] = useState<Selection | null>(null)
  const [card, setCard] = useState<{ front: string; back: string } | null>(null)
  const [flash, setFlash] = useState("")
  const [highlights, setHighlights] = useState<Highlight[]>([])
  const notePathFor = path.replace(/\.pdf$/i, " highlights.md")

  const loadHighlights = () => api.file(notePathFor).then((f) => setHighlights(parseHighlights(f.content)), () => setHighlights([]))

  useEffect(() => {
    void loadHighlights()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])
  useVaultEvents((e) => {
    if (e.type === "file" && e.path === notePathFor) void loadHighlights()
  })

  useEffect(() => {
    const el = host.current
    if (!el) return
    let cancelled = false
    el.innerHTML = ""
    const task = pdfjs.getDocument({ url: api.raw(path) })
    task.promise.then(async (doc) => {
      if (cancelled) return
      setPages(doc.numPages)
      const width = Math.min(el.clientWidth || 800, 900)
      for (let n = 1; n <= doc.numPages; n++) {
        if (cancelled) return
        const page = await doc.getPage(n)
        const base = page.getViewport({ scale: 1 })
        const scale = width / base.width
        const viewport = page.getViewport({ scale })
        const wrap = document.createElement("div")
        wrap.className = "relative mb-6 border border-line bg-white"
        wrap.dataset.page = String(n)
        wrap.style.width = `${viewport.width}px`
        wrap.style.height = `${viewport.height}px`
        wrap.style.setProperty("--scale-factor", String(scale))
        wrap.style.setProperty("--total-scale-factor", String(scale))
        const canvas = document.createElement("canvas")
        const ratio = window.devicePixelRatio || 1
        canvas.width = Math.floor(viewport.width * ratio)
        canvas.height = Math.floor(viewport.height * ratio)
        canvas.style.width = "100%"
        canvas.style.height = "100%"
        const text = document.createElement("div")
        text.className = "textLayer"
        wrap.append(canvas, text)
        el.append(wrap)
        await page.render({ canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined }).promise
        await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport }).render()
      }
      const target = Number(params.get("page"))
      if (target) el.querySelector(`[data-page="${target}"]`)?.scrollIntoView({ block: "start" })
    }).catch(() => {})
    return () => {
      cancelled = true
      void task.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  useEffect(() => {
    const onUp = () => {
      const s = window.getSelection()
      const text = s?.toString().trim() ?? ""
      if (!s || !text || !host.current?.contains(s.anchorNode)) {
        if (!card) setSel(null)
        return
      }
      const pageEl = (s.anchorNode?.parentElement as HTMLElement | null)?.closest<HTMLElement>("[data-page]")
      const rect = s.getRangeAt(0).getBoundingClientRect()
      setSel({ text: text.replace(/\s+/g, " "), page: Number(pageEl?.dataset.page ?? 1), x: rect.left + rect.width / 2, y: rect.top })
    }
    document.addEventListener("mouseup", onUp)
    document.addEventListener("touchend", onUp)
    return () => {
      document.removeEventListener("mouseup", onUp)
      document.removeEventListener("touchend", onUp)
    }
  }, [card])

  const save = async (withCard?: { front: string; back: string }) => {
    if (!sel) return
    await api.highlight({ pdf: path, page: sel.page, text: sel.text, card: withCard })
    setFlash(t("added"))
    setTimeout(() => setFlash(""), 1500)
    setSel(null)
    setCard(null)
    window.getSelection()?.removeAllRanges()
    void loadHighlights()
  }

  const jump = (page: number) => host.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" })

  return (
    <div className="mx-auto grid max-w-[80rem] gap-x-10 px-5 pb-10 pt-6 sm:px-10 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="min-w-0">
        <div className="mb-6 flex items-center justify-between border-b border-line pb-2 text-[14px] text-muted">
          <span className="truncate text-fg">{path}</span>
          <span className="tabular-nums">{t("pageCount", { n: pages })}</span>
        </div>
        <div ref={host} className="overflow-x-auto" />
      </div>
      <aside className="mt-10 xl:mt-0">
        <section className="border-t border-line pt-3 xl:sticky xl:top-4">
          <h2 className="label mb-3 flex items-center justify-between">
            <span>{t("highlights")}</span>
            {highlights.length > 0 && (
              <Link href={notePath(notePathFor)} className="link text-[13px] font-normal">
                {t("open")}
              </Link>
            )}
          </h2>
          <ul className="divide-y divide-line border-y border-line">
            {highlights.map((h) => (
              <li key={h.line}>
                <button onClick={() => jump(h.page)} className="grid w-full grid-cols-[2.5rem_1fr] gap-2 py-2 text-left text-[14px] hover:text-signal">
                  <span className="tabular-nums text-muted">p. {h.page}</span>
                  <span className="line-clamp-3">{h.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </aside>
      {sel && (
        <div className="fixed z-30 -translate-x-1/2 -translate-y-full border border-fg bg-bg text-[14px]" style={{ left: Math.max(120, Math.min(window.innerWidth - 120, sel.x)), top: Math.max(56, sel.y - 8) }} onMouseUp={(e) => e.stopPropagation()}>
          {card ? (
            <form
              className="w-80 space-y-2 p-3"
              onSubmit={(e) => {
                e.preventDefault()
                void save(card)
              }}
            >
              <label className="block">
                <span className="label">{t("question")}</span>
                <textarea autoFocus rows={2} value={card.front} onChange={(e) => setCard({ ...card, front: e.target.value })} className="mt-1 w-full resize-none border border-line bg-transparent p-1.5 outline-none focus:border-signal" />
              </label>
              <label className="block">
                <span className="label">{t("answer")}</span>
                <textarea rows={3} value={card.back} onChange={(e) => setCard({ ...card, back: e.target.value })} className="mt-1 w-full resize-none border border-line bg-transparent p-1.5 outline-none focus:border-signal" />
              </label>
              <button className="w-full border border-fg bg-fg py-1.5 text-bg hover:border-signal hover:bg-signal" disabled={!card.front.trim() || !card.back.trim()}>
                {t("highlightCard")}
              </button>
            </form>
          ) : (
            <div className="flex">
              <button onClick={() => void save()} className="flex items-center gap-1.5 px-3 py-2 hover:text-signal">
                <BookmarkPlus size={14} /> {t("highlightNote")}
              </button>
              <button onClick={() => setCard({ front: "", back: sel.text })} className="flex items-center gap-1.5 border-l border-line px-3 py-2 hover:text-signal">
                <Layers size={14} /> {t("highlightCard")}
              </button>
            </div>
          )}
        </div>
      )}
      {flash && <div className="fixed bottom-6 left-1/2 z-30 -translate-x-1/2 border border-line bg-bg px-4 py-2 text-[14px]">{flash}</div>}
    </div>
  )
}
