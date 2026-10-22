import type { SearchHit } from "@gyrus/core"
import { useEffect, useState } from "react"
import { Link, useSearchParams } from "wouter"
import { Page } from "../components/Section"
import { api } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { renderSnippet } from "../lib/render"
import { notePath } from "../lib/vault"

export function Search() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const q = params.get("q") ?? ""
  const [input, setInput] = useState(q)
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  useEffect(() => {
    setInput(q)
    if (q.trim().length < 2) return setHits(null)
    let live = true
    api.search(q, 100).then((h) => live && setHits(h), () => live && setHits([]))
    return () => {
      live = false
    }
  }, [q])
  const groups = new Map<string, SearchHit[]>()
  for (const h of hits ?? []) groups.set(h.path, [...(groups.get(h.path) ?? []), h])
  return (
    <Page title={t("searchResults")}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setParams({ q: input })
        }}
      >
        <input
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t("searchPlaceholder")}
          aria-label={t("search")}
          className="w-full border-b border-fg bg-transparent py-2 text-[22px] outline-none placeholder:text-muted focus:border-signal"
        />
      </form>
      {hits && (
        <p className="mt-3 text-[14px] tabular-nums text-muted">
          {hits.length} {t("results").toLowerCase()}
        </p>
      )}
      <div className="mt-8 space-y-8">
        {[...groups].map(([path, list]) => (
          <section key={path} className="border-t border-line pt-3">
            <Link href={notePath(path)} className="heading link text-[18px]">
              {list[0].title}
            </Link>
            <span className="ml-3 text-[13px] text-muted">{path}</span>
            <ul className="mt-2 space-y-1">
              {list.map((h) => (
                <li key={h.line}>
                  <Link href={`${notePath(path)}?line=${h.line}`} className="block py-0.5 text-fg/80 hover:text-fg [&_b]:font-[650] [&_b]:text-fg" dangerouslySetInnerHTML={{ __html: renderSnippet(h.snippet) }} />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {hits && !hits.length && <p className="text-muted">{t("noResults")}</p>}
      </div>
    </Page>
  )
}
