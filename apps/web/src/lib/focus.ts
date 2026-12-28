const isShown = (el: Element | null) => !!el && el !== document.body && el.checkVisibility()

/** The keyboard goes on in the page that is shown or in the one beside it, unless something in it has the focus. With `ifLost` also not if anything else has. */
export function toPage({ ifLost = false, beside = false } = {}): void {
  // By then a window that was on top has given the focus back.
  requestAnimationFrame(() => {
    const page = [...document.querySelectorAll<HTMLElement>(beside ? "aside.panel" : "main.panel")].find(isShown)
    const at = document.activeElement
    if (!page || (isShown(at) && (ifLost || page.contains(at)))) return
    page.focus({ preventScroll: true })
  })
}
