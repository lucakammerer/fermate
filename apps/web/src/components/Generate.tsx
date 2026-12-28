import { useEffect, useRef, useState } from "react"
import { type GeneratedCard, api } from "../lib/api"
import { isDemo } from "../lib/demo"
import { tell } from "../lib/dialog"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"
import { Modal } from "./Dialog"

/** Whether the server has a key for suggestions. Without one nothing in the app speaks of them. */
export function useSuggestions(): boolean {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    if (!isDemo) api.aiAvailable().then((r) => setAvailable(r.available), () => {})
  }, [])
  return available
}

/** Suggests cards for a note. They are asked for only with the button, and added only if they are picked. */
export function Generate({ path, onClose }: { path: string; onClose: () => void }) {
  const { t } = useI18n()
  const [cards, setCards] = useState<GeneratedCard[] | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => void (open.current = false)
  }, [])

  const work = async (job: () => Promise<void>) => {
    setBusy(true)
    try {
      await job()
    } catch (e) {
      if (open.current) tell(e as Error)
    }
    setBusy(false)
  }
  const run = () =>
    work(async () => {
      const r = await api.generate(path)
      setCards(r)
      setPicked(new Set(r.map((_, i) => i)))
    })
  const add = () =>
    work(async () => {
      await api.addCards(path, cards!.filter((_, i) => picked.has(i)))
      onClose()
    })
  const toggle = (i: number) => setPicked((s) => new Set(s.has(i) ? [...s].filter((x) => x !== i) : [...s, i]))

  return (
    <Modal className="dialog big" label={t("suggest")} onClose={onClose}>
      <h2>{t("suggest")}</h2>
      <p>{cards && !cards.length ? t("suggestNone") : t("suggestText")}</p>
      {cards?.map((c, i) => (
        <label key={i} className="row pickable">
          <span>
            <span dangerouslySetInnerHTML={{ __html: renderInline(c.front) }} />
            {c.back && <span className="m" dangerouslySetInnerHTML={{ __html: renderInline(c.back) }} />}
          </span>
          <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} />
        </label>
      ))}
      <div className="acts">
        <button className="btn alt" onClick={onClose}>
          {t("cancel")}
        </button>
        {cards?.length ? (
          <button className="btn" disabled={busy || !picked.size} onClick={() => void add()}>
            {t("addCards", { n: picked.size })}
          </button>
        ) : (
          <button className="btn" disabled={busy} onClick={() => void run()}>
            {busy ? t("suggesting") : t(cards ? "retry" : "suggest")}
          </button>
        )}
      </div>
    </Modal>
  )
}
