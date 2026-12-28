import type { SearchHit } from "@gyrus/core"
import { Plus } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useSearchParams } from "wouter"
import { Lines } from "../components/Lines"
import { useActions } from "../lib/actions"
import { api } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { cardLine, renderSnippet } from "../lib/render"
import "./views.css"

const PAUSE = 180
const MAX = 100

/** A note whose title fits is a hit with all of its lines. Only those with the words in them are shown, or the first. */
const fitting = (hits: SearchHit[]) => hits.filter((h) => h.snippet.includes("[[[") || hits.find((x) => x.path === h.path) === h)

export function Search() {
  const { t } = useI18n()
  const actions = useActions()
  const [params, setParams] = useSearchParams()
  const q = params.get("q") ?? ""
  const [input, setInput] = useState(q)
  const [found, setFound] = useState<{ q: string; hits: SearchHit[]; more?: boolean; failed?: boolean } | null>(null)
  const typed = input.trim()
  const field = useRef<HTMLInputElement>(null)

  // Also when the search window looks for something else in this tab.
  useEffect(() => setInput(q), [q])
  useEffect(() => field.current!.focus(), [])
  useEffect(() => {
    if (typed.length < 2) return setFound(null)
    let live = true
    const timer = setTimeout(() => {
      setParams({ q: typed }, { replace: true })
      api.search(typed, MAX).then((hits) => live && setFound({ q: typed, hits: fitting(hits), more: hits.length === MAX }), () => live && setFound({ q: typed, hits: [], failed: true }))
    }, PAUSE)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed])

  return (
    <div className="in narrow">
      <div className="head">
        <h1>{t("search")}</h1>
      </div>
      <input ref={field} type="search" className="input" value={input} onChange={(e) => setInput(e.target.value)} placeholder={t("searchNotes")} aria-label={t("searchNotes")} enterKeyHint="search" />
      <div role="status">
        {found && !found.hits.length ? (
          <div className="empty">
            <h2>{t(found.failed ? "offlineTitle" : "noResults")}</h2>
            <p>{found.failed ? t("noAnswer") : t("noResultsText")}</p>
            {!found.failed && (
              <button className="btn" onClick={() => void actions.createNote(found.q)}>
                <Plus className="icon" />
                {t("createNamed", { name: found.q })}
              </button>
            )}
          </div>
        ) : (
          found && <p className="m fine count">{found.more ? t("firstHits", { n: found.hits.length }) : t("hits", { n: found.hits.length })}</p>
        )}
      </div>
      {found && <Lines lines={found.hits.map((h) => ({ ...h, html: renderSnippet(cardLine(h.snippet)) }))} />}
    </div>
  )
}
