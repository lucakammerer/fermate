import "./lib/renamed"
import "katex/dist/katex.min.css"
import "./index.css"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import { base } from "./lib/base"
import { applyTheme } from "./lib/theme"

applyTheme()
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register(`${base}/sw.js`))
}
