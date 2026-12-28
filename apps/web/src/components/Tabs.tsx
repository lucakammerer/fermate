import { APP_NAME } from "@fermate/core"
import { ArrowLeft, ArrowRight, BookOpenText, Calendar, FileText, GraduationCap, Hash, House, type LucideIcon, Menu, Plus, Search, SlidersHorizontal, X } from "lucide-react"
import { type KeyboardEvent, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { openMenu } from "../lib/dialog"
import { useI18n } from "../lib/i18n"
import { type Tab, parse, tabs, useTabs } from "../lib/tabs"
import { nameOf, titleOf, useVault } from "../lib/vault"
import { Cards } from "./icons"

const DRAGGED = "text/fermate-tab"

/** What an address is called in its tab. */
function useTitles(): (href: string) => [icon: LucideIcon, title: string] {
  const { t } = useI18n()
  const { files, courses } = useVault()
  return (href) => {
    const { path, params, file } = parse(href)
    if (file) {
      const course = courses.find((c) => c.path === file)
      if (course) return [GraduationCap, course.title]
      return /\.pdf$/i.test(file) ? [BookOpenText, nameOf(file).replace(/\.pdf$/i, "")] : [FileText, titleOf(files, file)]
    }
    if (path.startsWith("/tag/")) return [Hash, decodeURIComponent(path.slice(5))]
    if (path === "/search") return [Search, params.get("q") || t("search")]
    if (path === "/review") return [Cards, courses.find((c) => c.id === params.get("course"))?.title ?? t("review")]
    if (path === "/plan") return [Calendar, t("planner")]
    if (path === "/courses") return [GraduationCap, t("courses")]
    if (path === "/settings") return [SlidersHorizontal, t("settings")]
    return path === "/" ? [House, t("today")] : [FileText, t("notFound")]
  }
}

export function TabRow({ onNew, onMenu }: { onNew: () => void; onMenu: () => void }) {
  const { t } = useI18n()
  const { tabs: all, active } = useTabs()
  const titles = useTitles()
  const list = useRef<HTMLDivElement>(null)
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null)
  const title = titles(tabs.href)[1]

  useEffect(() => {
    document.title = `${title} · ${APP_NAME}`
  }, [title])
  useEffect(() => {
    list.current?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [active, all.length, title])

  // Closing it would only bring it back.
  const last = all.length === 1 && parse(all[0].href).path === "/"
  const at = (id: string) => all.findIndex((x) => x.id === id)
  /** The focus is at its place before the next key comes. */
  const then = (change: () => void, id?: string) => {
    flushSync(change)
    list.current?.querySelector<HTMLElement>(id ? `[data-tab="${id}"]` : "[aria-selected=true]")?.focus()
  }

  const onKeyDown = (e: KeyboardEvent, tab: Tab) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    if (step && (e.shiftKey || e.altKey)) {
      then(() => tabs.move(tab.id, at(tab.id) + step), tab.id)
    } else if (step) {
      const next = all[(at(tab.id) + step + all.length) % all.length]
      then(() => tabs.select(next.id), next.id)
    } else if (e.key === "Delete" || e.key === "Backspace") {
      then(() => tabs.close(tab.id))
    } else if (e.key === "Enter" || e.key === " ") tabs.select(tab.id)
    else return
    e.preventDefault()
  }

  return (
    <div className="tabs" ref={list}>
      <button className="menu-open" aria-label={t("menu")} onClick={onMenu}>
        <Menu className="icon" />
      </button>
      <div role="tablist" aria-label={t("tabs")} className="tab-list">
        {all.map((tab) => {
          const [Icon, name] = titles(tab.href)
          const on = tab.id === active
          const mark = over?.id === tab.id ? (over.after ? " after" : " before") : ""
          return (
            <div
              key={tab.id}
              role="presentation"
              className={`tab${on ? " on" : ""}${mark}`}
              onAuxClick={(e) => e.button === 1 && (e.preventDefault(), tabs.close(tab.id))}
              onContextMenu={(e) =>
                openMenu(e, [
                  !last && { label: t("closeTab"), icon: X, run: () => tabs.close(tab.id) },
                  all.length > 1 && { label: t("closeOthers"), run: () => tabs.closeOthers(tab.id) },
                  all.length > 1 && "line",
                  at(tab.id) > 0 && { label: t("tabLeft"), icon: ArrowLeft, run: () => tabs.move(tab.id, at(tab.id) - 1) },
                  at(tab.id) < all.length - 1 && { label: t("tabRight"), icon: ArrowRight, run: () => tabs.move(tab.id, at(tab.id) + 1) },
                ])
              }
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAGGED)) return
                e.preventDefault()
                const r = e.currentTarget.getBoundingClientRect()
                const after = e.clientX > r.left + r.width / 2
                if (over?.id !== tab.id || over.after !== after) setOver({ id: tab.id, after })
              }}
              onDrop={(e) => {
                const id = e.dataTransfer.getData(DRAGGED)
                if (!id || !over) return
                e.preventDefault()
                const others = all.filter((x) => x.id !== id)
                const to = others.findIndex((x) => x.id === tab.id)
                if (to >= 0) tabs.move(id, to + Number(over.after))
              }}
            >
              <a
                role="tab"
                data-tab={tab.id}
                href={tab.href}
                tabIndex={on ? 0 : -1}
                aria-selected={on}
                aria-keyshortcuts="Delete Shift+ArrowLeft Shift+ArrowRight"
                title={name}
                draggable
                onDragStart={(e) => (e.dataTransfer.setData(DRAGGED, tab.id), (e.dataTransfer.effectAllowed = "move"))}
                onDragEnd={() => setOver(null)}
                onClick={(e) => (e.preventDefault(), tabs.select(tab.id))}
                onKeyDown={(e) => onKeyDown(e, tab)}
              >
                <Icon className="icon" />
                <span className="cut">{name}</span>
              </a>
              {!last && (
                <button className="shut" tabIndex={-1} aria-label={`${t("closeTab")}: ${name}`} onClick={() => tabs.close(tab.id)}>
                  <X className="icon" />
                </button>
              )}
            </div>
          )
        })}
      </div>
      <button className="tab-new" aria-label={t("newTab")} title={t("newTab")} onClick={onNew}>
        <Plus className="icon" />
      </button>
    </div>
  )
}
