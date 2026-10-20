import { useEffect, useState } from "react"
import { Link } from "wouter"
import { Page, Section } from "../components/Section"
import { type Mention, api } from "../lib/api"
import { useVaultEvents } from "../lib/events"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"
import { notePath } from "../lib/vault"

export function Tag({ tag }: { tag: string }) {
  const { t } = useI18n()
  const [data, setData] = useState<{ notes: { path: string; title: string }[]; lines: Mention[] } | null>(null)
  const load = () => void api.tag(tag).then(setData, () => setData({ notes: [], lines: [] }))
  useEffect(load, [tag])
  useVaultEvents(load)
  if (!data) return null
  const byNote = new Map<string, Mention[]>()
  for (const l of data.lines) byNote.set(l.path, [...(byNote.get(l.path) ?? []), l])
  return (
    <Page title={`#${tag}`}>
      {data.notes.length > 0 && (
        <Section title={t("taggedNotes")}>
          <ul className="space-y-1.5">
            {data.notes.map((n) => (
              <li key={n.path}>
                <Link href={notePath(n.path)} className="link">
                  {n.title}
                </Link>
                <span className="ml-3 text-[13px] text-muted">{n.path}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {byNote.size > 0 && (
        <Section title={t("taggedLines")}>
          <div className="space-y-6">
            {[...byNote].map(([path, lines]) => (
              <div key={path}>
                <Link href={notePath(path)} className="heading link text-[18px]">
                  {lines[0].title}
                </Link>
                <ul className="mt-2 divide-y divide-line border-y border-line">
                  {lines.map((l) => (
                    <li key={l.line}>
                      <Link href={`${notePath(path)}?line=${l.line}`} className="block py-2 text-[15px] hover:text-signal" dangerouslySetInnerHTML={{ __html: renderInline(l.text.replace(/^[-*+]\s+(\[.\]\s+)?/, "")) }} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Section>
      )}
      {!data.notes.length && !byNote.size && <p className="text-muted">{t("noResults")}</p>}
    </Page>
  )
}
