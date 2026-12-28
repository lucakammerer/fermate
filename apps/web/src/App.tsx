import { useEffect, useState } from "react"
import { Link, Route, Router, Switch } from "wouter"
import { Bar } from "./components/Bar"
import { Dialogs } from "./components/Dialog"
import { Empty } from "./components/Empty"
import { Frame } from "./components/Frame"
import { Note, Pdf } from "./components/Later"
import { Palette } from "./components/Palette"
import { Shortcuts } from "./components/Shortcuts"
import { base } from "./lib/base"
import { useDemoEnd } from "./lib/demo"
import { helps, openHelp } from "./lib/dialog"
import { I18nProvider, useI18n } from "./lib/i18n"
import { decodePath, outside } from "./lib/nav"
import { VaultProvider } from "./lib/vault"
import { Courses } from "./pages/Courses"
import { Notes } from "./pages/Notes"
import { Plan } from "./pages/Plan"
import { Review } from "./pages/Review"
import { Search } from "./pages/Search"
import { Settings } from "./pages/Settings"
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

function Pages() {
  return (
    <Switch>
      <Route path="/" component={Today} />
      <Route path="/review" component={Review} />
      <Route path="/notes" component={Notes} />
      <Route path="/courses" component={Courses} />
      <Route path="/plan" component={Plan} />
      <Route path="/search" component={Search} />
      <Route path="/settings" component={Settings} />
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
