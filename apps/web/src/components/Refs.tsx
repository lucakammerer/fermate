import type { Backlink } from "@gyrus/core"
import type { ReactNode } from "react"
import { Link } from "wouter"
import type { Mention } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { renderSnippet } from "../lib/render"
import { notePath } from "../lib/vault"

interface Ref {
  path: string
  title: string
  line: number
  text: string
}

const snippet = (s: string) => renderSnippet(s.replace(/^\s*(?:[-*+]\s+(?:\[.\]\s+)?|#+\s+)/, "").replace(/\s\^[\w-]+$/, ""))

function List({ title, refs, children }: { title: string; refs: Ref[]; children: (ref: Ref) => ReactNode }) {
  if (!refs.length) return null
  return (
    <section className="sec">
      <h2>{title}</h2>
      {refs.map((r) => (
        <div key={`${r.path}:${r.line}`} className="row">
          <Link href={`${notePath(r.path)}?line=${r.line}`}>
            <span className="b">{r.title}</span>
            <p className="m" dangerouslySetInnerHTML={{ __html: snippet(r.text) }} />
          </Link>
          {children(r)}
        </div>
      ))}
    </section>
  )
}

/** What other notes say about this one. Nothing at all, if there is nothing. */
export function Refs({ backlinks, mentions, onBeside, onLink }: { backlinks: Backlink[]; mentions: Mention[]; onBeside: (path: string) => void; onLink: (mention: Ref) => void }) {
  const { t } = useI18n()
  if (!backlinks.length && !mentions.length) return null
  // Two links in one line are one place.
  const places = backlinks.filter((b, i) => backlinks.findIndex((x) => x.path === b.path && x.line === b.line) === i)
  return (
    <div className="refs">
      <List title={t("backlinks")} refs={places}>
        {(r) => (
          <button className="btn bare wide-only" onClick={() => onBeside(r.path)}>
            {t("openSideShort")}
          </button>
        )}
      </List>
      <List title={t("mentions")} refs={mentions}>
        {(r) => (
          <button className="btn alt" onClick={() => onLink(r)}>
            {t("linkIt")}
          </button>
        )}
      </List>
    </div>
  )
}
