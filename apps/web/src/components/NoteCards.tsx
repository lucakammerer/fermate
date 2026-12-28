import type { DueCard } from "@fermate/core"
import type { Ref } from "react"
import { Link } from "wouter"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"
import { Panel } from "./Panel"

/** On one line, without the bullets of an answer that is a list. */
const flat = (md: string) => renderInline(md.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "").replace(/\s*\n\s*/g, ", "))

/** The cards of a note. */
export function NoteCards({ ref, open, path, cards, waiting, stateOf, onJump, onWrite }: { ref: Ref<HTMLElement>; open: boolean; path: string; cards: DueCard[]; waiting: number; stateOf: (card: DueCard) => string; onJump: (line: number) => void; onWrite: () => void }) {
  const { t } = useI18n()
  return (
    <Panel ref={ref} open={open} label={t("cardsHere")}>
      <h2>{cards.length ? t("nCards", { n: cards.length }) : t("courseNoCards")}</h2>
      {cards.length > 0 && (
        <div className="scroll">
          {cards.map((c) => (
            <button key={c.key} className="pick-card" onClick={() => onJump(c.line)}>
              <span dangerouslySetInnerHTML={{ __html: flat(c.kind === "cloze" ? c.back : c.front) }} />
              <small>{stateOf(c)}</small>
            </button>
          ))}
        </div>
      )}
      <p className="m fine">{t("cardHint")}</p>
      {waiting > 0 ? (
        <Link href={`/review?path=${encodeURIComponent(path)}`} className="btn alt">
          {t(waiting === cards.length ? "learnThese" : "learnSome", { n: waiting })}
        </Link>
      ) : (
        !cards.length && (
          <button className="btn alt" onClick={onWrite}>
            {t("writeCard")}
          </button>
        )
      )}
    </Panel>
  )
}
