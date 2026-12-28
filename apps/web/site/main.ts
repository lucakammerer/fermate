import { parseCards } from "@fermate/core"
import { planUntil } from "./plan"

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const isGerman = document.documentElement.lang === "de"
const say = (de: string, en: string) => (isGerman ? de : en)
const still = matchMedia("(prefers-reduced-motion: reduce)")

const shown = $(".window")
const frame = $<HTMLIFrameElement>("iframe")

const app = () => {
  try {
    return frame.contentWindow?.document.documentElement.hasAttribute("data-demo") ? frame.contentWindow : undefined
  } catch {
    return undefined
  }
}
/** Somebody comes back from the app, and the window shows the page that was open there. */
const goOn = () => {
  const left = sessionStorage.getItem("fermate.left")
  const shown = app()
  if (!left || !shown) return
  const { href, top } = JSON.parse(left) as { href: string; top: number }
  sessionStorage.removeItem("fermate.left")
  shown.history.replaceState(shown.history.state, "", href)
  shown.dispatchEvent(new PopStateEvent("popstate", { state: { website: top } }))
}
const loaded = () => {
  const isApp = !!app()
  goOn()
  frame.hidden = !isApp
  shown.querySelector("p")!.hidden = isApp
  frame.classList.remove("loading")
  // Its first picture is there a moment later.
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove("coming")))
}
frame.addEventListener("load", loaded)
addEventListener("pagereveal", (e) => {
  goOn()
  // The picture of the app stays until the window has its own.
  if (e.viewTransition && frame.classList.contains("loading")) document.documentElement.classList.add("coming")
})
addEventListener("pageshow", goOn)
if (frame.contentDocument?.readyState === "complete" && frame.contentWindow?.location.href !== "about:blank") loaded()
else frame.classList.add("loading")

/** Resolves when the window is in the middle of the screen, or after half a second. */
function intoView() {
  const { top, bottom } = shown.getBoundingClientRect()
  if (top < innerHeight * 0.75 && bottom > innerHeight * 0.25) return
  shown.scrollIntoView({ block: "center", behavior: still.matches ? "auto" : "smooth" })
  if (!still.matches) return new Promise<unknown>((done) => (addEventListener("scrollend", done, { once: true }), setTimeout(done, 500)))
}

for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-open]")) {
  link.addEventListener("click", async (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    await intoView()
    location.href = app()?.location.href ?? link.href
  })
}

const line = $("#try")
const cards = $("#cards")
const plain = (html: string) => html.replace(/<\/?mark[^>]*>/g, "")
function showCards() {
  const found = parseCards("line.md", `- ${line.textContent.replace(/\s+/g, " ").trim()}`)
  line.classList.toggle("card", found.length > 0)
  if (!found.length) return cards.replaceChildren(say("Noch keine Karte. Es fehlt >> mit einer Antwort dahinter.", "Not a card yet. It needs >> with an answer after it."))
  cards.replaceChildren(
    ...found.flatMap(({ front, back }) => {
      const question = document.createElement("dt")
      const answer = document.createElement("dd")
      question.textContent = plain(front)
      answer.textContent = plain(back)
      return [question, answer]
    }),
  )
}
line.addEventListener("input", showCards)
line.addEventListener("keydown", (e) => e.key === "Enter" && e.preventDefault())
showCards()

const slider = $<HTMLInputElement>("#plan input")
const bars = Array.from({ length: Number(slider.max) }, () => document.createElement("i"))
$(".days").append(...bars)
function showPlan() {
  const { exam, perDay, counts } = planUntil(Number(slider.value), new Date())
  const day = exam.toLocaleDateString(say("de-DE", "en-GB"), { day: "numeric", month: "long" })
  const date = say(`Prüfung am ${day}`, `Exam on ${day}`)
  const pace = `${perDay} ${say("neue Karten am Tag", "new cards a day")}`
  $(".exam b").textContent = date
  $(".exam span").textContent = pace
  slider.ariaValueText = `${date}, ${pace}`
  const most = Math.max(...counts)
  bars.forEach((bar, day) => {
    bar.style.transform = `scaleY(${Math.max(0.03, (counts[day] ?? 0) / most)})`
    bar.classList.toggle("off", !counts[day])
  })
}
slider.addEventListener("input", showPlan)
showPlan()

const copy = $<HTMLButtonElement>(".command button")
copy.addEventListener("click", async () => {
  await navigator.clipboard.writeText($(".command pre").textContent)
  copy.textContent = say("Kopiert", "Copied")
  setTimeout(() => (copy.textContent = say("Kopieren", "Copy")), 1600)
})
