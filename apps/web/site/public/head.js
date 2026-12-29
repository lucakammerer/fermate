// Runs before the first paint, so it is a plain script and no module.
const root = document.documentElement
const frame = document.currentScript.dataset.frame !== undefined
root.classList.add("js")

const theme = () => {
  const own = localStorage.getItem("fermate.theme")
  if (own === "light" || own === "dark") root.dataset.theme = own
  else delete root.dataset.theme
}
try {
  theme()
  // The app in the frame has the switch.
  addEventListener("storage", theme)
  // The app leads back to this page.
  if (frame) sessionStorage.setItem("fermate.site", location.pathname)
} catch {
  // Without storage the page follows the system.
}

if (frame) {
  // The scenes can load after somebody already did something in them.
  addEventListener("input", (e) => (e.target.dataset.own = ""), true)

  let width = 0
  // The frame is as big as the app would be in this window. On a phone the height changes with every scroll, that one is left alone.
  const fit = () => {
    if (width === innerWidth && matchMedia("(pointer: coarse)").matches) return
    width = innerWidth
    root.style.setProperty("--vw", innerWidth)
    root.style.setProperty("--vh", innerHeight)
  }
  fit()
  addEventListener("resize", fit)
  // The window comes out of the app and does not rise a second time.
  addEventListener("pagereveal", (e) => e.viewTransition && root.classList.add("back"))
}
