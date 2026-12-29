import "./lib/renamed"
import "katex/dist/katex.min.css"
import "./app.css"
import { StrictMode } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import { Note, Pdf } from "./components/Later"
import { base } from "./lib/base"
import { isDemo, isFramed } from "./lib/demo"
import { nav } from "./lib/nav"
import { applyTheme } from "./lib/theme"

applyTheme()
if (isFramed) document.documentElement.dataset.framed = ""
const root = createRoot(document.getElementById("root")!)
const render = () =>
  flushSync(() =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  )
// The browser paints as soon as the scripts in index.html are through, so everything has to be there by then. For a note its code is one of them.
if (/\.md$/i.test(nav.file ?? "")) void Note.load(render).catch(render)
else render()

const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 500))
// Without a connection, or when the page is left, it is loaded once it is needed.
idle(() => void Note.load().then(() => Pdf.load()).catch(() => {}))

// It would keep pages of the demo for longer than the demo is there.
if ("serviceWorker" in navigator && import.meta.env.PROD && !isDemo) {
  // Without a connection the next page does it.
  window.addEventListener("load", () => void navigator.serviceWorker.register(`${base}/sw.js`).catch(() => {}))
}
