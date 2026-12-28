/** The two springs of app.css: `sp` goes a little too far and comes back, `sm` does not. */
type Ease = "sp" | "sm" | "ease-out" | "ease-in-out" | "ease-in"

const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")
const FADE_MS = 120
const springs = new Map<string, string>()
const curve = (ease: Ease): string => {
  if (ease !== "sp" && ease !== "sm") return ease
  if (!springs.has(ease)) springs.set(ease, getComputedStyle(document.documentElement).getPropertyValue(`--${ease}`).trim())
  return springs.get(ease)!
}

/** Moves an element. It takes input all the while. Whoever wants less motion gets a short fade. */
export function play(el: Element, from: Keyframe, to: Keyframe, ms: number, ease: Ease = "sm", { delay = 0, fill = "backwards" as FillMode, part }: { delay?: number; fill?: FillMode; part?: string } = {}): Animation {
  const fade = (k: Keyframe): Keyframe => ({ opacity: k.opacity ?? 1 })
  const less = reduced.matches
  return el.animate(less ? [fade(from), fade(to)] : [from, to], { duration: less ? FADE_MS : ms, delay: less ? 0 : delay, easing: less ? "ease-out" : curve(ease), fill, pseudoElement: part })
}

const over = (a: Animation) => a.finished.then(() => true, () => false)

/** What an element looks like in the middle of a motion. */
const now = (el: Element): Keyframe => {
  const { opacity, transform } = getComputedStyle(el)
  return { opacity: Number(opacity), transform: transform === "none" ? "none" : transform }
}

/** A picture of an element, to go away in its place. It takes no input and has no names that belong to the one before. */
export function copyOf(el: HTMLElement): HTMLElement {
  const copy = document.createElement("div")
  for (const { name, value } of el.attributes) if (name === "class" || name === "style" || name.startsWith("data-")) copy.setAttribute(name, value)
  const inner = el.cloneNode(true) as HTMLElement
  const both = <T extends Element>(selector: string, take: (old: T, now: T) => void) => {
    const twins = inner.querySelectorAll<T>(selector)
    el.querySelectorAll<T>(selector).forEach((old, i) => take(old, twins[i]))
  }
  both<HTMLCanvasElement>("canvas", (old, twin) => old.width && twin.getContext("2d")!.drawImage(old, 0, 0))
  both<HTMLSelectElement>("select", (old, twin) => (twin.selectedIndex = old.selectedIndex))
  inner.querySelectorAll("[id]").forEach((x) => x.removeAttribute("id"))
  copy.append(...inner.childNodes)
  copy.inert = true
  copy.setAttribute("aria-hidden", "true")
  return copy
}

/** What came and went between two frames leaves without a picture. */
export const wasSeen = (el: Element): boolean => !el.getAnimations().some((a) => a.pending)

/** Lets a copy go to `to` and takes it out of the page. */
export function leave(copy: HTMLElement, to: Keyframe, ms: number, ease: Ease = "ease-in"): void {
  void over(play(copy, now(copy), to, ms, ease, { fill: "forwards" })).then(() => copy.remove())
}

/** A picture of an element at its place on the screen, as it looks now. */
function pictureOf(el: HTMLElement): HTMLElement {
  const start = now(el)
  const { transformOrigin } = getComputedStyle(el)
  for (const a of el.getAnimations()) a.cancel()
  const { left, top, width, height } = el.getBoundingClientRect()
  const copy = copyOf(el)
  Object.assign(copy.style, { position: "fixed", inset: "auto", left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, margin: "0", translate: "none", transformOrigin, ...start })
  return copy
}

/** Something in a page goes away, and what comes in its place is there already. */
export function goes(el: HTMLElement, to: Keyframe, ms: number): HTMLElement | undefined {
  if (el.getAnimations({ subtree: true }).some((a) => a.pending)) return
  const copy = pictureOf(el)
  delete copy.dataset.card
  const { scrollTop } = el
  el.before(copy)
  copy.scrollTop = scrollTop
  leave(copy, to, ms, "ease-out")
  return copy
}

/** Things come up one after the other. */
export const rises = (all: Iterable<Element>, { from = "translateY(10px)", ms = 460, ease = "sm" as Ease, delay = 0, step = 22 } = {}): void =>
  [...all].slice(0, 14).forEach((x, i) => play(x, { opacity: 0, transform: from }, { opacity: 1, transform: "none" }, ms, ease, { delay: delay + i * step }))

/** The parts of a view. */
const rise = (view: Element) => rises([...view.querySelectorAll(".head, .hero, .stats, .tile, .entry, .row, .card, .in > .btn, .sec > h2, .empty > *")].filter((x) => !x.parentElement!.closest(".tile, .entry, .row, .card")))

/** How one page follows another: deeper comes from the right, back from the left. Learning opens above everything. */
export type Way = "push" | "pop" | "swap" | "open" | "close"

/** The page that is about to go, as it looks now. It has to be asked for while the page is still there. */
export interface Left {
  copy: HTMLElement
  top: number
}
export function pageLeaves(view: HTMLElement): Left {
  const copy = copyOf(view)
  Object.assign(copy.style, now(view))
  // What only fades can be in the middle of it.
  const fading = copy.querySelectorAll<HTMLElement>("[data-fade]")
  view.querySelectorAll("[data-fade]").forEach((x, i) => (fading[i].style.opacity = getComputedStyle(x).opacity))
  return { copy, top: view.scrollTop }
}

/** Brings the new page in and the old one out. The new one takes input from its first frame. */
export function pageArrives(view: HTMLElement, { copy, top }: Left, way: Way): void {
  const above = way === "close"
  if (above) view.after(copy)
  else view.before(copy)
  copy.scrollTop = top
  if (way === "open" || way === "close") {
    const card = (page: HTMLElement) => page.querySelector<HTMLElement>("[data-card]")
    const [small, big] = way === "open" ? [card(copy), card(view)] : [card(view), card(copy)]
    const study = above ? copy : view
    if (small && big && isInView(small) && !reduced.matches) return morph(small, big, study, way === "open" ? copy : undefined)
    if (above) return leave(copy, { opacity: 0 }, 130, "ease-out")
    play(view, { opacity: 0 }, { opacity: 1 }, 160, "ease-out")
    // Its words come when those of the page before are gone.
    view.querySelectorAll("[data-fade]").forEach((x) => play(x, { opacity: 0 }, { opacity: now(x).opacity }, 200, "ease-out", { delay: 90 }))
    const pile = big?.parentElement
    if (pile) play(pile, { opacity: 0, transform: "translateY(26px) scale(0.965)" }, { opacity: 1, transform: "none" }, 460, "sp", { delay: 90 })
    return leave(copy, { opacity: 1 }, 200)
  }
  if (morphing) leave(morphing.shell, { opacity: 0 }, 120)
  const side = { push: 1, pop: -1, swap: 0 }[way]
  // Its words are gone before those of the new one can be read.
  leave(copy, { opacity: 0, transform: side ? `translateX(${side * -36}px)` : "none" }, 110, "ease-out")
  if (side) play(view, { opacity: 0, transform: `translateX(${side * 44}px)` }, { opacity: 1, transform: "none" }, 480)
  else {
    play(view, { opacity: 0 }, { opacity: 1 }, 200, "ease-out")
    rise(view)
  }
}

const isInView = (el: HTMLElement) => {
  const r = el.getBoundingClientRect()
  return r.height > 60 && r.bottom > 0 && r.top < innerHeight
}

interface Morph {
  shell: HTMLElement
  all: Animation[]
  hidden: Set<HTMLElement>
}
let morphing: Morph | undefined

/**
 * The card on "Today" becomes the first card to study, or the other way round. One shell with the pictures of both
 * goes from place to place, and what is around the card in `study` only fades. In the middle of it the same shell turns back.
 */
function morph(small: HTMLElement, big: HTMLElement, study: HTMLElement, today?: HTMLElement): void {
  const open = !!today
  const rest = study.querySelectorAll("[data-fade]")
  const after = (a: Animation) => over(a).then(() => (open ? today : study).remove())
  if (morphing) {
    const { all, hidden } = morphing
    for (const el of [small, big]) {
      hidden.add(el)
      el.style.visibility = "hidden"
    }
    for (const a of all) a.reverse()
    if (open) play(study, { opacity: 0 }, { opacity: 1 }, 220, "ease-out")
    else leave(study, { opacity: 0 }, 220, "ease-in-out")
    if (open) void after(all[0])
    return
  }
  const [a, z] = [small, big].map((el) => el.getBoundingClientRect())
  const [from, to] = [small, big].map((el) => getComputedStyle(el))
  const box = (r: DOMRect, { borderRadius }: CSSStyleDeclaration, boxShadow: string) => ({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, borderRadius, boxShadow })
  const none = to.boxShadow.replace(/rgba?\([^)]*\)|color\([^)]*\)/g, "transparent")
  const [A, Z] = [box(a, from, none), box(z, to, to.boxShadow)]
  const [photo, page] = [copyOf(small), copyOf(big)]
  // A photo that is a little larger below the pointer stays so.
  ;[...small.children].forEach((x, i) => ((photo.children[i] as HTMLElement).style.transform = getComputedStyle(x).transform))
  Object.assign(photo.style, { position: "absolute", inset: "0", width: "100%", height: "100%", minHeight: "0", transform: "none", borderRadius: "inherit", transition: "none", visibility: "" })
  Object.assign(page.style, { position: "absolute", left: "50%", top: "50%", width: `${z.width}px`, height: `${z.height}px`, maxHeight: "none", translate: "-50% -50%", background: "none", boxShadow: "none", visibility: "" })
  const shell = document.createElement("div")
  Object.assign(shell.style, { position: "fixed", zIndex: "6", overflow: "clip", background: "var(--panel)", pointerEvents: "none" }, open ? A : Z)
  shell.inert = true
  shell.append(page, photo)
  study.parentElement!.append(shell)
  const hidden = new Set([small, big])
  for (const el of hidden) el.style.visibility = "hidden"

  const both = { fill: "both" as const }
  const move = play(shell, open ? A : Z, open ? Z : A, open ? 460 : 400, "sm", both)
  const all = open
    ? [move, play(photo, { opacity: 1 }, { opacity: 0 }, 190, "ease-in-out", { ...both, delay: 40 }), play(page, { opacity: 0 }, { opacity: 1 }, 220, "ease-out", { ...both, delay: 185 })]
    : [move, play(page, { opacity: 1 }, { opacity: 0 }, 110, "ease-out", both), play(photo, { opacity: 0 }, { opacity: 1 }, 200, "ease-out", { ...both, delay: 70 })]
  morphing = { shell, all, hidden }
  void Promise.all(all.map(over)).then(() => {
    for (const el of hidden) el.style.visibility = ""
    shell.remove()
    morphing = undefined
  })
  if (open) {
    play(study, { opacity: 0 }, { opacity: 1 }, 220, "ease-out")
    rest.forEach((x) => play(x, { opacity: 0 }, { opacity: now(x).opacity }, 260, "ease-out", { delay: 190 }))
    void after(move)
  } else {
    rest.forEach((x) => play(x, { opacity: now(x).opacity }, { opacity: 0 }, 90, "ease-out", both))
    void after(play(study, { opacity: 1 }, { opacity: 0 }, 220, "ease-in-out", { ...both, delay: 50 }))
  }
}

/** Where the last press was, for as long as something can come out of it. */
let pressed: { rect: DOMRect; at: number } | undefined
const ORIGIN_MS = 600
globalThis.document?.addEventListener(
  "click",
  (e) => {
    const el = (e.target as Element).closest("button, a, [role=button]")
    pressed = el ? { rect: el.getBoundingClientRect(), at: e.timeStamp } : undefined
  },
  true,
)

/** What was closed: its last picture goes back to where it came from, and the page below has the input again. */
function closes(el: HTMLElement, scrim: boolean, to: Keyframe, ms: number): void {
  if (!wasSeen(el)) return
  const host = [...document.querySelectorAll<HTMLElement>("dialog[open]")].filter((x) => x !== el).at(-1) ?? document.querySelector<HTMLElement>(".app")!
  const copy = pictureOf(el)
  copy.style.zIndex = "70"
  if (scrim) {
    const shade = Object.assign(document.createElement("div"), { className: "scrim", inert: true })
    shade.style.zIndex = "70"
    host.append(shade)
    leave(shade, { opacity: 0 }, 200, "ease-out")
  }
  host.append(copy)
  leave(copy, to, ms)
}

/** A dialog that has just opened grows out of the button that was pressed for it. Returns what closes it. */
export function opens(el: HTMLDialogElement): () => void {
  const from = pressed && performance.now() - pressed.at < ORIGIN_MS ? pressed.rect : undefined
  const r = el.getBoundingClientRect()
  if (from) el.style.transformOrigin = `${from.left + from.width / 2 - r.left}px ${from.top + from.height / 2 - r.top}px`
  const small = { opacity: 0, transform: from ? "scale(0.86)" : "scale(0.96)" }
  play(el, { transform: small.transform }, { transform: "none" }, 380, from ? "sm" : "sp")
  // It covers the words behind it long before it has its size.
  play(el, { opacity: 0 }, { opacity: 1 }, 110, "ease-out")
  play(el, { opacity: 0 }, { opacity: 1 }, 240, "ease-out", { part: "::backdrop" })
  return () => closes(el, true, small, 150)
}

/** The same for a menu, which grows out of the corner at its button. */
export function unfolds(el: HTMLElement): () => void {
  play(el, { opacity: 0, transform: "scale(0.92)" }, { opacity: 1, transform: "none" }, 300, "sp")
  return () => closes(el, false, { opacity: 0, transform: "scale(0.96)" }, 110)
}

/** And for the notice at the bottom. */
export function shows(el: HTMLElement): () => void {
  play(el, { opacity: 0, transform: "translateY(24px) scale(0.95)" }, { opacity: 1, transform: "none" }, 420, "sp")
  return () => {
    if (!wasSeen(el)) return
    const copy = pictureOf(el)
    document.querySelector(".app")!.append(copy)
    leave(copy, { opacity: 0, transform: "translateY(12px)" }, 180)
  }
}

/** Something opens or closes in the flow, like the notes below a course. Turns back from any height. */
export function folds(el: HTMLElement, open: boolean, done?: () => void): void {
  const height = el.getAnimations().length || !open ? el.offsetHeight : 0
  const from = { height: `${height}px`, opacity: height ? now(el).opacity : 0 }
  for (const a of el.getAnimations()) a.cancel()
  if (reduced.matches) return done?.()
  const a = play(el, from, { height: open ? `${el.scrollHeight}px` : "0px", opacity: open ? 1 : 0 }, 420, "sm", { fill: open ? "none" : "forwards" })
  void over(a).then((ended) => ended && done?.())
}

/** FLIP: where everything with a name in `data-flip` is now. */
export const placesIn = (root: HTMLElement): Map<string, DOMRect> => new Map([...root.querySelectorAll<HTMLElement>("[data-flip]")].map((el) => [el.dataset.flip!, el.getBoundingClientRect()]))

/** Then, after the change: what was there slides from its old place, what is new comes up. */
export function flip(root: HTMLElement, before: Map<string, DOMRect>): void {
  for (const el of root.querySelectorAll<HTMLElement>("[data-flip]")) {
    const old = before.get(el.dataset.flip!)
    if (old) slides(el, old)
    else play(el, { opacity: 0, transform: "scale(0.94)" }, { opacity: 1, transform: "none" }, 400, "sp")
  }
}

/** Slides an element from where another one was. */
export function slides(el: Element, from: DOMRect): void {
  const to = el.getBoundingClientRect()
  const [x, y] = [from.left - to.left, from.top - to.top]
  if (Math.abs(x) + Math.abs(y) > 1) play(el, { transform: `translate(${x}px, ${y}px)` }, { transform: "none" }, 450)
}

/** Beside the pile, where the graded cards go. */
const beside = (side: number) => `translateX(${side * 110}%) rotate(${side * 7}deg)`

/** A card to study comes up from the pile, or with a side from there. */
export function cardComes(el: HTMLElement, side: number): void {
  if (!side) return void play(el, { opacity: 0.4, transform: "translateY(13px) scale(0.955)" }, { opacity: 1, transform: "none" }, 420, "sp")
  play(el, { transform: beside(side) }, { transform: "none" }, 460)
  play(el, { opacity: 0 }, { opacity: 1 }, 120, "ease-out")
}

/** A graded card flies to its side and fades when it is off the pile. Without a side it is covered by the one that comes back. */
export function cardGoes(el: HTMLElement, side: number): void {
  const copy = goes(el, side ? { transform: beside(side) } : { opacity: 0, transform: "translateY(13px) scale(0.955)" }, side ? 340 : 300)
  if (!copy || !side) return
  copy.style.zIndex = "1"
  play(copy, { opacity: 1 }, { opacity: 0 }, 200, "ease-out", { delay: 140, fill: "both" })
}

/** The question makes room, and the answer comes up below it. */
export function answerComes(card: HTMLElement, question: HTMLElement, answer: HTMLElement): void {
  answer.hidden = true
  const [before, top] = [card.offsetHeight, question.getBoundingClientRect().top]
  answer.hidden = false
  const height = card.offsetHeight
  if (height !== before) play(card, { height: `${before}px`, overflow: "hidden" }, { height: `${height}px`, overflow: "hidden" }, 460)
  play(question, { transform: `translateY(${top - question.getBoundingClientRect().top}px)` }, { transform: "none" }, 460)
  play(answer, { opacity: 0, transform: "translateY(16px)" }, { opacity: 1, transform: "none" }, 420, "sm", { delay: 70 })
}
