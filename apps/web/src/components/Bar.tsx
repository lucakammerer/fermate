import { APP_NAME } from "@fermate/core"
import { ChevronRight } from "lucide-react"
import { Fragment, type ReactNode, createContext, useContext, useEffect, useLayoutEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { Link } from "wouter"
import { play } from "../lib/motion"
import { nav, parse } from "../lib/nav"

/** Where the bar takes what a view gives it. The frame makes one for the page and one for what is at its side. */
export const BarPlaces = createContext<{ path: Element | null; tools: Element | null; side?: boolean }>({ path: null, tools: null })

export interface Step {
  href: string
  name: string
}

function Path({ title, path }: { title: string; path: Step[] }) {
  const first = useRef<HTMLElement>(null)
  const page = parse(nav.state.href).path
  useLayoutEffect(() => {
    const line = first.current?.parentElement
    if (line && nav.state.came !== "start") play(line, { opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }, 320)
  }, [page])
  return (
    <>
      {path.map((s) => (
        <Fragment key={s.href}>
          <Link href={s.href}>{s.name}</Link>
          <ChevronRight className="icon" />
        </Fragment>
      ))}
      <b ref={first} className="cut">
        {title}
      </b>
    </>
  )
}

/** What stands in the bar above a view: `title` is what the view is called, `path` where it belongs, and the children are what can be done with it. */
export function Bar({ title, path = [], children }: { title: string; path?: Step[]; children?: ReactNode }) {
  const places = useContext(BarPlaces)
  useEffect(() => {
    if (!places.side) document.title = `${title} · ${APP_NAME}`
  }, [title, places.side])
  return (
    <>
      {places.path && createPortal(<Path title={title} path={path} />, places.path)}
      {places.tools && createPortal(children, places.tools)}
    </>
  )
}
