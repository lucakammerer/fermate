import { Section } from "./Section"
import { useEffect, useState } from "react"
import { type GeneratedCard, api } from "../lib/api"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"

export function Generate({ path }: { path: string }) {
  const { t } = useI18n()
  const [available, setAvailable] = useState(false)
  const [cards, setCards] = useState<GeneratedCard[] | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [state, setState] = useState<"idle" | "busy" | "error">("idle")
  const [error, setError] = useState("")

  useEffect(() => {
    api.aiAvailable().then((r) => setAvailable(r.available), () => {})
  }, [])
  if (!available) return null

  const fail = (e: Error) => {
    setError(e.message)
    setState("error")
  }

  const run = async () => {
    setState("busy")
    try {
      const r = await api.generate(path)
      setCards(r)
      setPicked(new Set(r.map((_, i) => i)))
      setState("idle")
    } catch (e) {
      fail(e as Error)
    }
  }

  const add = async () => {
    if (!cards) return
    await api.addCards(path, cards.filter((_, i) => picked.has(i))).then(() => setCards(null), fail)
  }

  return (
    <Section title={t("generate")} hint={t("generateHint")}>
      <button onClick={() => void run()} disabled={state === "busy"} className="link disabled:opacity-50">
        {state === "busy" ? t("generating") : t("generateRun")}
      </button>
      {state === "error" && <p className="text-[13px] text-signal">{error}</p>}
      {cards && (
        <>
          <ul className="mt-6 max-w-[60ch] divide-y divide-line border-y border-line">
            {cards.map((c, i) => (
              <li key={i}>
                <label className="flex cursor-pointer gap-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={picked.has(i)}
                    onChange={() => setPicked((s) => (s.has(i) ? new Set([...s].filter((x) => x !== i)) : new Set([...s, i])))}
                    className="mt-1 accent-[#f25c05]"
                  />
                  <span className="min-w-0">
                    <span className="block" dangerouslySetInnerHTML={{ __html: renderInline(c.front) }} />
                    {c.back && <span className="block whitespace-pre-line text-muted" dangerouslySetInnerHTML={{ __html: renderInline(c.back) }} />}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <button onClick={() => void add()} disabled={!picked.size} className="mt-5 bg-fg px-5 py-2.5 text-bg hover:bg-signal disabled:opacity-40">
            {t("addCards", { n: picked.size })}
          </button>
        </>
      )}
    </Section>
  )
}
