import { type FsrsCard, newBlockId, nextCard, parseCards, preview, scheduleOpts } from "@fermate/core"
import { type Say, intervals } from "../src/lib/interval"
import { planUntil } from "./plan"

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const all = <T extends Element = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)]
const isGerman = document.documentElement.lang === "de"
const say = (de: string, en: string) => (isGerman ? de : en)
const still = matchMedia("(prefers-reduced-motion: reduce)")

type Wait = (ms: number) => Promise<void>
interface Scene {
  first: () => void
  /** The whole picture, for everyone who wants no motion. */
  last: () => void
  run: (wait: Wait) => Promise<void>
}

/** What starts a scene once more, by its id. */
const again: Record<string, () => void> = {}

/** Runs a scene once when most of it is in view, or it fills most of the window. What the visitor does in it ends that for good, and `taken` puts it in order before. */
function play(el: HTMLElement, { first, last, run }: Scene, taken?: () => void) {
  let turn = 0
  let isTaken = false
  const start = () => {
    if (isTaken) return
    seen.disconnect()
    const mine = ++turn
    if (still.matches) return last()
    first()
    void run((ms) => new Promise((go) => setTimeout(() => mine === turn && go(), ms)))
  }
  const seen = new IntersectionObserver(
    (entries) => {
      const { intersectionRect, boundingClientRect, rootBounds } = entries.at(-1)!
      if (intersectionRect.height > 0.6 * Math.min(boundingClientRect.height, rootBounds!.height)) start()
    },
    { threshold: Array.from({ length: 21 }, (_, i) => i / 20) },
  )
  const take = () => {
    if (isTaken) return
    isTaken = true
    seen.disconnect()
    turn++
    taken!()
  }
  if (taken) for (const does of ["click", "input", "focusin"]) el.addEventListener(does, take, true)
  addEventListener("beforeprint", () => {
    if (isTaken) return
    seen.disconnect()
    turn++
    last()
  })
  again[el.id] = start
  if (taken && (el.querySelector("[data-own]") || el.contains(document.activeElement))) return take()
  if (still.matches) last()
  else first()
  seen.observe(el)
}

async function type(wait: Wait, text: string, show: (part: string) => void, from = 0) {
  for (let i = from; i <= text.length; i++) {
    show(text.slice(0, i))
    await wait(text[i - 1] === " " ? 70 : 34)
  }
}

/* A line becomes a card. */

const line = $("#try")
const cards = $("#cards")
const written = line.textContent
const plain = (html: string) => html.replace(/<\/?mark[^>]*>/g, "")
function showCards() {
  const found = parseCards("line.md", `- ${line.textContent.replace(/\s+/g, " ").trim()}`)
  line.classList.toggle("card", found.length > 0)
  cards.classList.toggle("none", !found.length)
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
const write = (text: string) => {
  // The same node, so that the caret stays.
  line.firstChild!.textContent = text
  showCards()
}
line.addEventListener("input", showCards)
line.addEventListener("keydown", (e) => e.key === "Enter" && e.preventDefault())
play(
  $("#line"),
  {
    first: () => write(written.split(" >>")[0]),
    last: () => write(written),
    async run(wait) {
      await wait(900)
      await type(wait, written, write, written.indexOf(" >>"))
    },
  },
  () => {
    if (line.dataset.own === undefined) write(written)
    else showCards()
    cards.ariaLive = "polite"
  },
)

/* The plan up to the exam. */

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
    bar.style.transform = `scaleY(${Math.max(0.02, (counts[day] ?? 0) / most)})`
    bar.classList.toggle("off", !counts[day])
  })
  $(".ends").style.setProperty("--part", `${counts.length / bars.length}`)
}
const until = (days: number | string) => {
  slider.value = `${days}`
  showPlan()
}
slider.addEventListener("input", showPlan)
play(
  $("#plan"),
  {
    first: () => until(slider.max),
    last: () => until(slider.defaultValue),
    async run(wait) {
      await wait(900)
      for (let days = Number(slider.max); days >= Number(slider.defaultValue); days--) {
        until(days)
        await wait(90)
      }
    },
  },
  showPlan,
)

/* Studying: the intervals come from the scheduler of the app. */

const words: Record<string, string> = isGerman
  ? { soon: "gleich", minutes: "in {n} Min.", hours: "in {n} Std.", days: "in {n} Tagen", days_one: "in 1 Tag", months: "in {n} Monaten", months_one: "in 1 Monat", years: "in {n} Jahren", years_one: "in 1 Jahr" }
  : { soon: "right away", minutes: "in {n} min", hours: "in {n} h", days: "in {n} days", days_one: "in 1 day", months: "in {n} months", months_one: "in 1 month", years: "in {n} years", years_one: "in 1 year" }
const word: Say = (key, vars) => ((vars?.n === 1 && words[`${key}_one`]) || words[key]).replace("{n}", `${vars?.n}`)
const pile = all("#learn article")
const reveal = $<HTMLButtonElement>("#learn .act > .btn")
const rates = all<HTMLButtonElement>("#learn .rate button")
/** How often the three cards were right before. The last one is new. */
const learned = [2, 3, 0].map((times) => {
  let card: FsrsCard | undefined
  for (let i = 0; i < times; i++) card = nextCard(card, 3, card?.due ?? new Date(), scheduleOpts())
  return card
})
let at = 0
function showCard(card: number, isOpen: boolean) {
  at = card
  pile.forEach((el, i) => {
    el.classList.toggle("now", i === at)
    el.classList.toggle("past", i < at)
  })
  $("#learn").classList.toggle("asks", !isOpen)
  for (const button of [reveal, ...rates]) button.classList.remove("down")
  reveal.hidden = isOpen
  $(".rate").hidden = !isOpen
  $("#learn .bar i").style.transform = `scaleX(${at / pile.length})`
  $("#learn .done span").textContent = say(`${at} von ${pile.length}`, `${at} of ${pile.length}`)
  const now = learned[at]?.due ?? new Date()
  const dues = Object.values(preview(learned[at], now, scheduleOpts()))
  const labels = intervals(word, say("de-DE", "en-GB"), dues, now.getTime())
  rates.forEach((button, i) => (button.querySelector("span")!.textContent = labels[i]))
}
async function press(wait: Wait, button: HTMLElement) {
  button.classList.add("down")
  await wait(170)
  button.classList.remove("down")
}
reveal.addEventListener("click", () => {
  showCard(at, true)
  rates[2].focus({ preventScroll: true })
})
for (const button of rates) {
  button.addEventListener("click", () => {
    showCard((at + 1) % pile.length, false)
    reveal.focus({ preventScroll: true })
  })
}
play(
  $("#learn"),
  {
    first: () => showCard(0, false),
    last: () => showCard(0, true),
    async run(wait) {
      await wait(1300)
      await press(wait, reveal)
      showCard(0, true)
      await wait(1900)
      await press(wait, rates[2])
      showCard(1, false)
      await wait(1500)
      await press(wait, reveal)
      showCard(1, true)
    },
  },
  () => {
    $(".pile").ariaLive = "polite"
    showCard(at, !!reveal.hidden)
  },
)

/* Marked text in a PDF becomes a card. */

const pdf = $("#pdf")
const question = $("#pdf [data-text]")
const asked = question.textContent
play(pdf, {
  first: () => {
    pdf.dataset.step = "0"
    question.textContent = ""
  },
  last: () => {
    pdf.dataset.step = "3"
    question.textContent = asked
  },
  async run(wait) {
    await wait(700)
    pdf.dataset.step = "1"
    await wait(1000)
    pdf.dataset.step = "2"
    await wait(900)
    await press(wait, $("#pdf .marking span:last-child"))
    pdf.dataset.step = "3"
    await wait(600)
    await type(wait, asked, (text) => (question.textContent = text))
  },
})

/* The first review writes an id to the end of the line. */

const folder = $("#folder")
const id = document.createElement("i")
id.textContent = ` ^${newBlockId()}`
const text = $("#excerpt").firstChild as Text
text.splitText(text.data.indexOf("\n", text.data.indexOf(">>"))).before(id)
play(folder, {
  first: () => folder.classList.add("before"),
  last: () => folder.classList.remove("before"),
  async run(wait) {
    await wait(1200)
    folder.classList.remove("before")
  },
})

/* On a wide window the list opens one scene at a time. */

const wide = matchMedia("(min-width: 821px)")
const items = all(".features > ul > li")
const open = (item: HTMLElement) => {
  for (const li of items) {
    li.classList.toggle("on", li === item)
    const button = li.querySelector("h3 button")
    if (button) button.ariaExpanded = `${li === item}`
  }
}
function buttons() {
  for (const li of items) {
    const title = li.querySelector("h3")!
    const button = title.querySelector("button")
    if (!wide.matches) button?.replaceWith(...button.childNodes)
    else if (!button) {
      const scene = li.querySelector(".scene")!.id
      const made = document.createElement("button")
      made.type = "button"
      made.append(...title.childNodes)
      made.addEventListener("click", () => {
        open(li)
        again[scene]()
      })
      made.setAttribute("aria-controls", scene)
      made.ariaExpanded = `${li.classList.contains("on")}`
      title.append(made)
    }
  }
}
wide.addEventListener("change", buttons)
buttons()
