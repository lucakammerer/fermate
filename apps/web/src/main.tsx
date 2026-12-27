import "katex/dist/katex.min.css"
import "./index.css"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { Router } from "wouter"
import { App } from "./App"
import { ROOT } from "./lib/root"
import { applyTheme } from "./lib/theme"

applyTheme()
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Router base={ROOT}>
      <App />
    </Router>
  </StrictMode>,
)

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register(`${ROOT}/sw.js`))
}
