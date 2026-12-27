import { Suspense, lazy, useCallback, useEffect, useState } from "react"
import { Link, Route, Router, Switch } from "wouter"
import { Dialogs } from "./components/Dialog"
import { Empty } from "./components/Empty"
import { Layout } from "./components/Layout"
import { Palette } from "./components/Palette"
import { Shortcuts } from "./components/Shortcuts"
import { base } from "./lib/base"
import { I18nProvider, useI18n } from "./lib/i18n"
import { routerOf, tabs } from "./lib/tabs"
import { VaultProvider, decodePath } from "./lib/vault"
import { Courses } from "./pages/Courses"
import { Plan } from "./pages/Plan"
import { Review } from "./pages/Review"
import { Search } from "./pages/Search"
import { Settings } from "./pages/Settings"
import { Tag } from "./pages/Tag"
import { Today } from "./pages/Today"

const Pdf = lazy(() => import("./pages/Pdf"))
const Note = lazy(() => import("./pages/Note").then((m) => ({ default: m.Note })))
const router = routerOf()

/** A link opens in its tab. With Cmd, Ctrl or the middle button it gets one of its own, as in a browser. */
function openInTab(e: MouseEvent) {
  if (e.defaultPrevented || (e.button !== 1 && !(e.button === 0 && (e.metaKey || e.ctrlKey)))) return
  const link = (e.target as Element).closest<HTMLAnchorElement>("a[href]")
  if (!link || link.target || link.origin !== location.origin || link.getAttribute("href") === "#") return
  e.preventDefault()
  tabs.open(link.pathname + link.search, { background: !e.shiftKey })
}

function Missing() {
  const { t } = useI18n()
  return (
    <Empty title={t("pageMissing")}>
      <Link href="/" className="btn">
        {t("toToday")}
      </Link>
    </Empty>
  )
}

export function App() {
  const [search, setSearch] = useState<"here" | "tab" | null>(null)
  const [help, setHelp] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setSearch("here")
      } else if (e.key === "?" && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) setHelp(true)
    }
    window.addEventListener("keydown", onKey)
    document.addEventListener("click", openInTab)
    document.addEventListener("auxclick", openInTab)
    return () => {
      window.removeEventListener("keydown", onKey)
      document.removeEventListener("click", openInTab)
      document.removeEventListener("auxclick", openInTab)
    }
  }, [])
  const showHelp = useCallback(() => setHelp(true), [])

  return (
    <I18nProvider>
      <Router {...router} base={base}>
        <VaultProvider>
          <Layout onSearch={() => setSearch("here")} onNewTab={() => setSearch("tab")}>
            <Switch>
              <Route path="/" component={Today} />
              <Route path="/review" component={Review} />
              <Route path="/courses" component={Courses} />
              <Route path="/plan" component={Plan} />
              <Route path="/search" component={Search} />
              <Route path="/settings" component={Settings} />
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
              <Route component={Missing} />
            </Switch>
          </Layout>
          {search && <Palette key={search} newTab={search === "tab"} onClose={() => setSearch(null)} onHelp={showHelp} />}
          {help && <Shortcuts onClose={() => setHelp(false)} />}
          <Dialogs />
        </VaultProvider>
      </Router>
    </I18nProvider>
  )
}
