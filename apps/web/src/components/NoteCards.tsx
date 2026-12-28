import type { DueCard } from "@fermate/core"
import { Link } from "wouter"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"

export interface Heading {
  level: number
  text: string
  line: number
}

/** On one line, without the bullets of an answer that is a list. */
const flat = (md: string) => renderInline(md.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "").replace(/\s*\n\s*/g, ", "))

/** The column beside a note: its headings, if it is long enough to need them, and its cards. */
export function NoteCards({ path, cards, waiting, outline, stateOf, onJump, onWrite }: { path: string; cards: DueCard[]; waiting: number; outline: Heading[]; stateOf: (card: DueCard) => string; onJump: (line: number) => void; onWrite: () => void }) {
  const { t } = useI18n()
  return (
    <aside className="insp">
      <div className="insp-in">
        {outline.length > 2 && (
          <nav className="toc" aria-label={t("outline")}>
            {outline.map((h) => (
              <button key={h.line} className="cut" style={{ paddingLeft: (h.level - 1) * 12 }} onClick={() => onJump(h.line)} dangerouslySetInnerHTML={{ __html: renderInline(h.text) }} />
            ))}
          </nav>
        )}
        <h3>{t("cardsHere")}</h3>
        {cards.length ? (
          <>
            <div className="minis">
              {cards.map((c) => (
                <button key={c.key} className="mini" title={stateOf(c)} onClick={() => onJump(c.line)}>
                  <span dangerouslySetInnerHTML={{ __html: flat(c.kind === "cloze" ? c.back : c.front) }} />
                  {c.kind !== "cloze" && <p dangerouslySetInnerHTML={{ __html: flat(c.back) }} />}
                </button>
              ))}
            </div>
            {waiting ? (
              <Link href={`/review?path=${encodeURIComponent(path)}`} className="btn alt">
                {t(waiting === cards.length ? "learnThese" : "learnSome", { n: waiting })}
              </Link>
            ) : (
              <p className="m fine">{t("noneDue")}</p>
            )}
          </>
        ) : (
          <>
            <p className="m fine">{t("noCardsYetText")}</p>
            <button className="btn alt" onClick={onWrite}>
              {t("writeCard")}
            </button>
          </>
        )}
      </div>
    </aside>
  )
}
