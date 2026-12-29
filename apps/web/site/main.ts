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
  // It was open in the other language.
  if (!href.startsWith(shown.document.documentElement.dataset.base!)) return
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
// No answer at all. If one still comes, `loaded` shows it.
setTimeout(() => {
  if (!frame.classList.contains("loading")) return
  frame.hidden = true
  shown.querySelector("p")!.hidden = false
}, 10_000)

// The bar gets its ground when the title goes below it.
new IntersectionObserver(([{ boundingClientRect, rootBounds }]) => $(".top").classList.toggle("over", boundingClientRect.top < rootBounds!.top), { rootMargin: "-52px 0px 0px", threshold: [0, 1] }).observe($("h1"))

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

const copy = $<HTMLButtonElement>(".command button")
copy.addEventListener("click", async () => {
  await navigator.clipboard.writeText($(".command pre").textContent)
  copy.textContent = say("Kopiert", "Copied")
  setTimeout(() => (copy.textContent = say("Kopieren", "Copy")), 1600)
})

// After the window, which has to be there first.
void import("./scenes")
