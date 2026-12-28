import { Activity, type MouseEvent, type ReactNode, Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Router } from "wouter"
import { base } from "../lib/base"
import { toPage } from "../lib/focus"
import { useI18n } from "../lib/i18n"
import { usePhone } from "../lib/media"
import { parse, routerOf, tabs, useTabs } from "../lib/tabs"
import { Modal } from "./Dialog"
import { Sidebar } from "./Sidebar"
import { TabRow } from "./Tabs"
import { Unsaved } from "./Unsaved"

const SideNote = lazy(() => import("../pages/Note").then((m) => ({ default: m.Note })))
const SidePdf = lazy(() => import("../pages/Pdf"))

/** How long a page may take until it is as long as it was. */
const GROW_MS = 2000

/** Going back to a page or a tab shows the place where it was left. */
function useScroll(href: string) {
  const ref = useRef<HTMLElement>(null)
  const places = useRef(new Map<string, number>())
  const keep = () => ref.current?.offsetParent && places.current.set(href, ref.current.scrollTop)

  useLayoutEffect(() => {
    const el = ref.current!
    const top = tabs.state.came === "link" ? 0 : (places.current.get(href) ?? 0)
    el.scrollTop = top
    if (!top) return
    const end = performance.now() + GROW_MS
    let frame = 0
    const put = () => {
      el.scrollTop = top
      if (el.scrollTop < top - 1 && performance.now() < end) frame = requestAnimationFrame(put)
    }
    const stop = () => cancelAnimationFrame(frame)
    put()
    const own = ["wheel", "pointerdown", "keydown"]
    for (const type of own) el.addEventListener(type, stop, { passive: true })
    return () => {
      stop()
      for (const type of own) el.removeEventListener(type, stop)
    }
  }, [href])
  return { ref, onScroll: keep }
}

function Panel({ id, children }: { id: string; children: ReactNode }) {
  const href = tabs.of(id)
  const side = parse(href).params.get("side")
  const [router] = useState(() => routerOf(id))
  // What is at the side is no other page.
  const page = href.replace(/[?&]side=[^&]*/, "")
  const scroll = useScroll(page)
  const last = useRef(side)
  useEffect(() => {
    // The button that opened or closed it is gone.
    if (last.current !== side) toPage({ ifLost: true, beside: !!side })
    last.current = side
  }, [side])
  return (
    <Router {...router} base={base}>
      <main className="panel" tabIndex={-1} {...scroll}>
        {children}
        <Unsaved />
      </main>
      {side && (
        <aside data-pane="side" className="panel aside" tabIndex={-1}>
          <Suspense fallback={null}>
            {/\.pdf$/i.test(side) ? <SidePdf key={side} path={side} pane="side" /> : <SideNote key={side} path={side} pane="side" />}
          </Suspense>
        </aside>
      )}
    </Router>
  )
}

/** The frame around the pages. A tab that is not shown keeps its state, but its effects and keys are off. */
export function Layout({ children, onSearch, onNewTab }: { children: ReactNode; onSearch: () => void; onNewTab: () => void }) {
  const { t } = useI18n()
  const phone = usePhone()
  const { active, seen } = useTabs()
  const [menu, setMenu] = useState(false)
  const { href } = tabs
  useEffect(() => setMenu(false), [href, active, phone])
  // What had the focus is gone with the page before.
  const page = parse(href).path
  const last = useRef(page)
  useEffect(() => {
    // Or it is still on the link in the sidebar, and there are many more before the page.
    if (last.current !== page) toPage({ ifLost: !document.activeElement?.closest(".side") })
    last.current = page
  }, [page])
  // Also a link to the page that is open already.
  const onClick = (e: MouseEvent) => (e.target as HTMLElement).closest("a") && setMenu(false)

  return (
    <div className="app">
      {!phone && <Sidebar onSearch={onSearch} />}
      <div className="main">
        <TabRow onNew={onNewTab} onMenu={() => setMenu(true)} />
        <div className="panels">
          {seen.map((id) => (
            <Activity key={id} mode={id === active ? "visible" : "hidden"}>
              <Panel id={id}>{children}</Panel>
            </Activity>
          ))}
        </div>
      </div>
      {menu && (
        <Modal className="sheet" label={t("menu")} onClose={() => setMenu(false)}>
          <div style={{ display: "contents" }} onClick={onClick}>
            <Sidebar onSearch={() => (setMenu(false), onSearch())} />
          </div>
        </Modal>
      )}
    </div>
  )
}
