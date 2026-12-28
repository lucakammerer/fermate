import { useEffect, useState } from "react"
import { Link, Route, Router, Switch } from "wouter"
import { Bar } from "./components/Bar"
import { Dialogs } from "./components/Dialog"
import { Empty } from "./components/Empty"
import { Frame } from "./components/Frame"
import { Note, Pdf } from "./components/Later"
import { Palette } from "./components/Palette"
import { Settings } from "./components/Settings"
import { Shortcuts } from "./components/Shortcuts"
import { base } from "./lib/base"
import { useDemoEnd } from "./lib/demo"
import { helps, openHelp, openSettings, settings } from "./lib/dialog"
import { I18nProvider, useI18n } from "./lib/i18n"
import { decodePath, nav, outside } from "./lib/nav"
import { VaultProvider } from "./lib/vault"
import { Courses } from "./pages/Courses"
import { Notes } from "./pages/Notes"
import { Plan } from "./pages/Plan"
import { Review } from "./pages/Review"
import { Search } from "./pages/Search"
import { Tag } from "./pages/Tag"
import { Today } from "./pages/Today"

function Missing() {
  const { t } = useI18n()
  return (
    <>
      <Bar title={t("notFound")} />
      <Empty title={t("pageMissing")}>
        <Link href="/" className="btn">
          {t("toToday")}
        </Link>
      </Empty>
    </>
  )
}

/** They are a layer and no page. The address still opens them. */
function ToSettings() {
  useEffect(() => {
    nav.instead(`${base}/`)
    openSettings()
  }, [])
  return null
}

function Pages() {
  return (
    <Switch>
      <Route path="/" component={Today} />
      <Route path="/review" component={Review} />
      <Route path="/notes" component={Notes} />
      <Route path="/courses" component={Courses} />
      <Route path="/plan" component={Plan} />
      <Route path="/search" component={Search} />
      <Route path="/settings" component={ToSettings} />
      <Route path="/tag/:tag">{(p) => <Tag tag={decodeURIComponent(p.tag)} />}</Route>
      <Route path="/note/*">{(p) => <Note path={decodePath(p["*"])} />}</Route>
      <Route path="/pdf/*">{(p) => <Pdf path={decodePath(p["*"])} />}</Route>
      <Route component={Missing} />
    </Switch>
  )
}

function Fermate() {
  const { t } = useI18n()
  const [searching, setSearching] = useState(false)
  const help = helps.use()
  const setting = settings.use()
  const end = useDemoEnd()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setSearching(true)
      } else if (e.key === "?" && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) openHelp()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  if (end)
    return (
      <Empty title={t(end === "demo_full" ? "demoFull" : "demoOver")}>
        <a href={`${base}/`} className="btn">
          {t("restart")}
        </a>
      </Empty>
    )
  return (
    <VaultProvider>
      <Frame onSearch={() => setSearching(true)}>
        <Pages />
      </Frame>
      {searching && <Palette onClose={() => setSearching(false)} />}
      {setting && <Settings onClose={() => settings.drop(setting)} />}
      {help && <Shortcuts onClose={() => helps.drop(help)} />}
      <Dialogs />
    </VaultProvider>
  )
}

export const App = () => (
  <I18nProvider>
    <Router {...outside} base={base}>
      <Fermate />
    </Router>
  </I18nProvider>
)
