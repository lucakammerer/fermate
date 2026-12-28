import { hoverTooltip } from "@codemirror/view"
import { api } from "../lib/api"
import { renderMarkdown } from "../lib/render"
import { notePath } from "./preview"

/** What a link leads to. It waits long enough not to open while somebody only reads or clicks. */
export const linkPreview = (missing: string) => hoverTooltip(
  (view, pos) => {
    const line = view.state.doc.lineAt(pos)
    for (const m of line.text.matchAll(/!?\[\[([^\]|\n]+?)(?:\\?\|[^\]\n]+)?\]\]/g)) {
      const from = line.from + m.index!
      const to = from + m[0].length
      if (pos < from || pos > to || /\.(png|jpe?g|gif|webp|svg|avif|pdf)$/i.test(m[1].split("#")[0])) continue
      return {
        pos: from,
        end: to,
        above: true,
        create: () => {
          const dom = document.createElement("div")
          dom.className = "cm-link-preview"
          dom.textContent = "…"
          api.preview(m[1], view.state.facet(notePath)).then(
            (p) => {
              dom.innerHTML = `<h3></h3><div class="card-body">${renderMarkdown(p.markdown)}</div>`
              dom.firstElementChild!.textContent = p.title
            },
            () => (dom.textContent = missing),
          )
          return { dom }
        },
      }
    }
    return null
  },
  { hoverTime: 700, hideOnChange: true },
)
