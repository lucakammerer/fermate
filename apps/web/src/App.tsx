import { lazy, Suspense, useEffect, useState } from "react"
import { Route, Switch } from "wouter"
import { Layout } from "./components/Layout"
import { Palette } from "./components/Palette"
import { Unsaved } from "./components/Unsaved"
import { I18nProvider } from "./lib/i18n"
import { VaultProvider, decodePath } from "./lib/vault"
import { Courses } from "./pages/Courses"
import { Dashboard } from "./pages/Dashboard"
import { Plan } from "./pages/Plan"
import { Review } from "./pages/Review"
import { Search } from "./pages/Search"
import { Tag } from "./pages/Tag"
import { Shortcuts } from "./components/Shortcuts"

const Pdf = lazy(() => import("./pages/Pdf"))
const Note = lazy(() => import("./pages/Note").then((m) => ({ default: m.Note })))

export function App() {
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setPalette((p) => !p)
      } else if (e.key === "?" && !(e.target as HTMLElement).closest("input, textarea, [contenteditable]")) setHelp((h) => !h)
      else if (e.key === "Escape") setHelp(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  return (
    <I18nProvider>
      <VaultProvider>
        <Layout onSearch={() => setPalette(true)}>
          <Switch>
            <Route path="/" component={Dashboard} />
            <Route path="/review" component={Review} />
            <Route path="/courses" component={Courses} />
            <Route path="/plan" component={Plan} />
            <Route path="/search" component={Search} />
            <Route path="/tag/:tag">{(p) => <Tag key={p.tag} tag={decodeURIComponent(p.tag)} />}</Route>
            <Route path="/note/*">
              {(p) => (
                <Suspense fallback={null}>
                  <Note key={p["*"]} path={decodePath(p["*"])} />
                </Suspense>
              )}
            </Route>
            <Route path="/pdf/*">
              {(p) => (
                <Suspense fallback={null}>
                  <Pdf key={p["*"]} path={decodePath(p["*"])} />
                </Suspense>
              )}
            </Route>
            <Route>
              <p className="p-10 text-muted">404</p>
            </Route>
          </Switch>
          <Unsaved />
        </Layout>
        {palette && <Palette onClose={() => setPalette(false)} onHelp={() => (setPalette(false), setHelp(true))} />}
        {help && <Shortcuts onClose={() => setHelp(false)} />}
      </VaultProvider>
    </I18nProvider>
  )
}
