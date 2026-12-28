import * as pdfjs from "pdfjs-dist"
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url"

pdfjs.GlobalWorkerOptions.workerSrc = worker

interface Page {
  el: HTMLElement
  pdf: pdfjs.PDFPageProxy
  /** Undefined while only the empty sheet is there. */
  task?: { cancel: () => void }
}

/** Puts the pages into `host`. Only those in view and the ones next to them are drawn, a script can have hundreds. */
export function showPdf(host: HTMLElement, url: string, { onReady, onDrawn, onError }: { onReady: (pages: number) => void; onDrawn: (page: HTMLElement) => void; onError: () => void }): () => void {
  host.replaceChildren()
  const loading = pdfjs.getDocument({ url })
  const pages = new Map<Element, Page>()
  let isOpen = true

  const draw = (page: Page) => {
    page.task?.cancel()
    const { el, pdf } = page
    const scale = el.clientWidth / pdf.getViewport({ scale: 1 }).width
    const viewport = pdf.getViewport({ scale })
    const canvas = document.createElement("canvas")
    const ratio = window.devicePixelRatio || 1
    canvas.width = Math.floor(viewport.width * ratio)
    canvas.height = Math.floor(viewport.height * ratio)
    const text = document.createElement("div")
    text.className = "textLayer"
    el.style.setProperty("--total-scale-factor", String(scale))
    const image = pdf.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
    const words = new pdfjs.TextLayer({ textContentSource: pdf.streamTextContent(), container: text, viewport })
    page.task = { cancel: () => (image.cancel(), words.cancel()) }
    // The old picture stays until the new one is done. Drawing is also stopped on purpose.
    Promise.all([image.promise, words.render()]).then(() => (el.replaceChildren(canvas, text), onDrawn(el)), () => {})
  }

  const near = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const page = pages.get(e.target)!
        if (e.isIntersecting) draw(page)
        else if (page.task) {
          page.task.cancel()
          page.task = undefined
          page.el.replaceChildren()
        }
      }
    },
    { root: host.closest(".panel"), rootMargin: "100% 0px" },
  )

  let width = host.clientWidth
  let timer: ReturnType<typeof setTimeout>
  const size = new ResizeObserver(() => {
    if (host.clientWidth === width || !host.clientWidth) return
    width = host.clientWidth
    clearTimeout(timer)
    timer = setTimeout(() => [...pages.values()].filter((p) => p.task).forEach(draw), 150)
  })

  loading.promise
    .then((doc) => Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1))))
    .then((all) => {
      if (!isOpen) return
      for (const [i, pdf] of all.entries()) {
        const el = document.createElement("div")
        const { width: w, height: h } = pdf.getViewport({ scale: 1 })
        el.className = "pdf-page"
        el.dataset.page = String(i + 1)
        el.style.aspectRatio = `${w} / ${h}`
        pages.set(el, { el, pdf })
      }
      host.replaceChildren(...pages.keys())
      for (const el of pages.keys()) near.observe(el)
      size.observe(host)
      onReady(all.length)
    })
    .catch(() => isOpen && onError())

  return () => {
    isOpen = false
    clearTimeout(timer)
    near.disconnect()
    size.disconnect()
    for (const p of pages.values()) p.task?.cancel()
    void loading.destroy()
  }
}
