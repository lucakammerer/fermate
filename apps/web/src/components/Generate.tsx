import { Sparkles } from "lucide-react"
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

  const run = async () => {
    setState("busy")
    try {
      const r = await api.generate(path)
      setCards(r)
      setPicked(new Set(r.map((_, i) => i)))
      setState("idle")
    } catch (e) {
      setError((e as Error).message)
      setState("error")
    }
  }

  const add = async () => {
    if (!cards) return
    await api.addCards(path, cards.filter((_, i) => picked.has(i)))
    setCards(null)
  }

  return (
    <section className="border-t border-line pt-3">
      <h2 className="label mb-3 flex items-center justify-between">
        <span>{t("generate")}</span>
        <button onClick={() => void run()} disabled={state === "busy"} className="flex items-center gap-1.5 text-[13px] font-normal text-fg hover:text-signal disabled:opacity-50">
          <Sparkles size={13} /> {state === "busy" ? t("generating") : t("generate")}
        </button>
      </h2>
      {state === "error" && <p className="text-[13px] text-signal">{error}</p>}
      {cards && (
        <>
          <ul className="divide-y divide-line border-y border-line">
            {cards.map((c, i) => (
              <li key={i}>
                <label className="flex cursor-pointer gap-2.5 py-2 text-[14px]">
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
          <button onClick={() => void add()} disabled={!picked.size} className="mt-3 w-full border border-fg bg-fg py-1.5 text-[14px] text-bg hover:border-signal hover:bg-signal disabled:opacity-40">
            {t("addCards", { n: picked.size })}
          </button>
        </>
      )}
    </section>
  )
}
