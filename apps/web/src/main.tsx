import "./lib/renamed"
import "katex/dist/katex.min.css"
import "./app.css"
import { StrictMode } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import { Note, Pdf } from "./components/Later"
import { base } from "./lib/base"
import { nav } from "./lib/nav"
import { applyTheme } from "./lib/theme"

/** The first picture waits for its photo, but not for long. */
const PHOTO_MS = 400

applyTheme()
if (nav.file) await (/\.pdf$/i.test(nav.file) ? Pdf : Note).load()
const root = createRoot(document.getElementById("root")!)
flushSync(() =>
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
await Promise.race([Promise.allSettled([...document.images].map((x) => x.decode())), new Promise((r) => setTimeout(r, PHOTO_MS))])
// index.html holds back the first frame until this is there.
document.body.append(Object.assign(document.createElement("i"), { id: "ready", hidden: true }))

// Then nothing has to be waited for when a note is opened.
const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 500))
idle(() => void Note.load().then(Pdf.load))

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register(`${base}/sw.js`))
}
