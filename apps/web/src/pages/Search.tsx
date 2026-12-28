import { SEARCH_MAX, type SearchHit, apiUrl } from "@fermate/core"
import { Plus } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useSearchParams } from "wouter"
import { Bar } from "../components/Bar"
import { Lines } from "../components/Lines"
import { useActions } from "../lib/actions"
import { api, known } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { renderHit } from "../lib/render"
import "./lists.css"

const PAUSE = 180

/** The title stands above the lines of a note already. */
const isTitle = (h: SearchHit) => h.snippet.replace(/\[\[\[|\]\]\]/g, "").replace(/^#\s+/, "") === h.title
/** A note whose title fits is a hit with all of its lines. Only those with the words in them are shown, or the first. */
const fitting = (all: SearchHit[]) => {
  const hits = all.filter((h) => !isTitle(h) || !all.some((x) => x.path === h.path && x !== h))
  return hits.filter((h) => h.snippet.includes("[[[") || hits.find((x) => x.path === h.path) === h)
}

interface Found {
  q: string
  hits: SearchHit[]
  more?: boolean
  failed?: boolean
}
const foundOf = (q: string, hits: SearchHit[]): Found => ({ q, hits: fitting(hits), more: hits.length === SEARCH_MAX })

export function Search() {
  const { t } = useI18n()
  const actions = useActions()
  const [params, setParams] = useSearchParams()
  const q = params.get("q") ?? ""
  const [input, setInput] = useState(q)
  const [found, setFound] = useState<Found | null>(() => {
    const hits = known<SearchHit[]>(apiUrl("/api/search", { q, limit: SEARCH_MAX }))
    return hits ? foundOf(q, hits) : null
  })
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
      api.search(typed, SEARCH_MAX).then((hits) => live && setFound(foundOf(typed, hits)), () => live && setFound({ q: typed, hits: [], failed: true }))
    }, PAUSE)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed])

  return (
    <div className="in">
      <Bar title={t("search")} />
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
      {found && <Lines lines={found.hits.map((h) => ({ ...h, html: renderHit(h.snippet) }))} />}
    </div>
  )
}
