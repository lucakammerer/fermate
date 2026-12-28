import { apiUrl } from "@fermate/core"
import { FileText } from "lucide-react"
import { useEffect, useState } from "react"
import { Link } from "wouter"
import { Bar } from "../components/Bar"
import { Empty } from "../components/Empty"
import { Lines } from "../components/Lines"
import { Wait } from "../components/Wait"
import { type Mention, api, known } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { cardLine, renderInline } from "../lib/render"
import { notePath, usePlaceOf } from "../lib/vault"
import "./lists.css"

export function Tag({ tag }: { tag: string }) {
  const { t } = useI18n()
  const placeOf = usePlaceOf()
  const [data, setData] = useState(() => known<{ notes: { path: string; title: string }[]; lines: Mention[] }>(apiUrl("/api/tag", { tag })))
  const [failed, setFailed] = useState(false)
  const load = () => void api.tag(tag).then((d) => (setData(d), setFailed(false)), () => setFailed(true))
  useEffect(load, [tag])
  useVaultEvents(load)
  const bar = <Bar title={`#${tag}`} path={[{ href: "/notes", name: t("notes") }]} />
  if (!data)
    return failed ? (
      <Empty title={t("offlineTitle")} text={t("noAnswer")}>
        {bar}
        <button className="btn" onClick={load}>
          {t("retry")}
        </button>
      </Empty>
    ) : (
      <>
        {bar}
        <Wait />
      </>
    )
  if (!data.notes.length && !data.lines.length)
    return (
      <Empty title={`#${tag}`} text={t("tagUnused")}>
        {bar}
        <Link href="/" className="btn">
          {t("toToday")}
        </Link>
      </Empty>
    )
  const lines = data.lines.map((l) => ({ ...l, html: renderInline(cardLine(l.text.replace(/^[-*+]\s+(\[.\]\s+)?/, "").replace(/\s+\^[A-Za-z0-9-]+$/, ""))) }))
  return (
    <div className="in">
      {bar}
      <div className="head">
        <h1>#{tag}</h1>
      </div>
      {data.notes.length > 0 && (
        <div className="entries">
          {data.notes.map((n) => (
            <Link key={n.path} href={notePath(n.path)} className="entry">
              <FileText className="icon" />
              <span className="cut">{n.title}</span>
              <small>{placeOf(n.path)}</small>
            </Link>
          ))}
        </div>
      )}
      <Lines lines={lines} />
    </div>
  )
}
