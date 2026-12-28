import { FileText } from "lucide-react"
import { useEffect, useState } from "react"
import { Link } from "wouter"
import { Empty } from "../components/Empty"
import { Lines } from "../components/Lines"
import { type Mention, api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { cardLine, renderInline } from "../lib/render"
import { folderOf, notePath } from "../lib/vault"
import "./views.css"

export function Tag({ tag }: { tag: string }) {
  const { t } = useI18n()
  const [data, setData] = useState<{ notes: { path: string; title: string }[]; lines: Mention[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const load = () => void api.tag(tag).then((d) => (setData(d), setFailed(false)), () => setFailed(true))
  useEffect(load, [tag])
  useVaultEvents(load)
  if (!data)
    return failed ? (
      <Empty title={t("offlineTitle")} text={t("noAnswer")}>
        <button className="btn" onClick={load}>
          {t("retry")}
        </button>
      </Empty>
    ) : null
  if (!data.notes.length && !data.lines.length)
    return (
      <Empty title={`#${tag}`} text={t("tagUnused")}>
        <Link href="/" className="btn">
          {t("toToday")}
        </Link>
      </Empty>
    )
  const lines = data.lines.map((l) => ({ ...l, html: renderInline(cardLine(l.text.replace(/^[-*+]\s+(\[.\]\s+)?/, "").replace(/\s+\^[A-Za-z0-9-]+$/, ""))) }))
  return (
    <div className="in narrow">
      <div className="head">
        <h1>#{tag}</h1>
      </div>
      {data.notes.length > 0 && (
        <div className="g3">
          {data.notes.map((n) => (
            <Link key={n.path} href={notePath(n.path)} className="tile">
              <FileText className="icon ic" />
              <b className="cut">{n.title}</b>
              <span className="m cut">{folderOf(n.path) || t("notes")}</span>
            </Link>
          ))}
        </div>
      )}
      <Lines lines={lines} />
    </div>
  )
}
