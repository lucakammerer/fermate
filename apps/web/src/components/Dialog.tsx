import { type KeyboardEvent, type MouseEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { ApiError } from "../lib/api"
import { type Dialog, type Menu, type Note, dialogs, menus, useSaid } from "../lib/dialog"
import { useI18n } from "../lib/i18n"
import { opens, shows, unfolds } from "../lib/motion"

const GAP = 8

/** Below `at` or above it, and from its other edge where it would not fit. */
function placeAt(el: HTMLElement, at: Menu["at"]) {
  el.style.maxHeight = `${innerHeight - 2 * GAP}px`
  const [w, h] = [el.offsetWidth, el.offsetHeight]
  const isRight = at.left + w > innerWidth - GAP
  const isBelow = at.bottom + 6 + h < innerHeight - GAP
  el.style.left = `${Math.max(GAP, Math.min(isRight ? at.right - w : at.left, innerWidth - w - GAP))}px`
  el.style.top = `${isBelow ? at.bottom + (at.top === at.bottom ? 0 : 6) : Math.max(GAP, at.top - h - 6)}px`
  el.style.transformOrigin = `${isRight ? "100%" : "0"} ${isBelow ? "0" : "100%"}`
}

/** Everything that opens on top of the page. It grows out of the button that was pressed, or with `at` out of that place. */
export function Modal({ className = "dialog", label, text, at, onClose, onKeyDown, children }: { className?: string; label: string; text?: string; at?: Menu["at"]; onClose: () => void; onKeyDown?: (e: KeyboardEvent) => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    if (at) placeAt(el, at)
    const closes = at ? unfolds(el) : opens(el)
    const first = el.querySelector<HTMLElement>("[data-first]") ?? el.querySelector<HTMLElement>("input, select, .btn:not(.alt)")
    first?.focus({ preventScroll: true })
    if (first instanceof HTMLInputElement) first.select()
    return () => {
      closes()
      // Gives the focus back to where it was, which only works while the dialog is in the page.
      el.close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onMouseDown = (e: MouseEvent) => {
    const r = ref.current!.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose()
  }

  const keys = (e: KeyboardEvent) => {
    onKeyDown?.(e)
    // The page behind has keys of its own, like Space in a review.
    e.stopPropagation()
    if (e.key !== "Tab" || e.defaultPrevented) return
    // The browser would go on to its own buttons after the last one.
    const all = [...ref.current!.querySelectorAll<HTMLElement>("a[href], input, select, textarea, button:not(:disabled)")].filter((x) => x.tabIndex >= 0 && x.offsetParent)
    if (document.activeElement !== all.at(e.shiftKey ? 0 : -1) && ref.current!.contains(document.activeElement) && document.activeElement !== ref.current) return
    e.preventDefault()
    all.at(e.shiftKey ? -1 : 0)?.focus()
  }

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={`layer ${className}`}
      aria-label={label}
      aria-describedby={text}
      onCancel={(e) => (e.preventDefault(), onClose())}
      onClose={(e) => e.target === e.currentTarget && !e.currentTarget.open && onClose()}
      onMouseDown={onMouseDown}
      onKeyDown={keys}
    >
      {children}
    </dialog>
  )
}

/** In words that help. The server and the browser have their own, in English. */
function reason(error: Error, t: ReturnType<typeof useI18n>["t"]): string {
  if (!(error instanceof ApiError)) return t("noAnswer")
  if (error.status === 409 || error.message.endsWith("already exists")) return t("taken")
  if (error.message === "demo_limit") return t("demoLimit")
  if (error.message === "demo_busy") return t("demoBusy")
  return error.message
}

function Question({ dialog: d }: { dialog: Dialog }) {
  const { t } = useI18n()
  const id = useId()
  const [name, setName] = useState(d.value ?? "")
  const [place, setPlace] = useState(d.places?.value ?? "")
  const title = d.title ?? t("failed")
  const text = d.error ? reason(d.error, t) : d.text
  return (
    <Modal label={title} text={text && id} onClose={() => d.answer(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          d.answer({ name: name.trim(), place })
        }}
      >
        <h2>{title}</h2>
        {text && <p id={id}>{text}</p>}
        {d.label && (
          <label className="field">
            <span>{d.label}</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" enterKeyHint="done" />
          </label>
        )}
        {d.places && (
          <label className="field">
            <span>{d.places.label}</span>
            <select className="input" value={place} onChange={(e) => setPlace(e.target.value)}>
              {d.places.options.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="acts">
          {d.action && (
            <button type="button" className="btn alt" onClick={() => d.answer(null)}>
              {t("cancel")}
            </button>
          )}
          <button className={d.danger ? "btn del" : "btn"} disabled={!!d.label && !name.trim()}>
            {d.action ?? t("close")}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function MenuList({ menu }: { menu: Menu }) {
  const { t } = useI18n()
  useLayoutEffect(() => {
    menu.button?.setAttribute("aria-expanded", "true")
    return () => menu.button?.removeAttribute("aria-expanded")
  }, [menu])
  // Gone before the item runs: the focus goes back to the page first, and the item may move it on.
  const close = () => menus.drop(menu)
  const onKeyDown = (e: KeyboardEvent) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")]
    const at = all.indexOf(document.activeElement as HTMLElement)
    const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[e.key]
    if (next === undefined) return
    e.preventDefault()
    all.at(next % all.length)?.focus()
  }
  return (
    <Modal className="menu" label={t("menu")} at={menu.at} onClose={close} onKeyDown={onKeyDown}>
      <div role="menu">
        {menu.items.map((item, i) =>
          item === "line" ? (
            <hr key={i} />
          ) : (
            item && (
              <button key={i} role="menuitem" data-first={i === menu.items.findIndex((x) => x && x !== "line") || undefined} className={item.danger ? "bad" : ""} onClick={() => (flushSync(close), item.run())}>
                {item.icon && <item.icon className="icon" />}
                {item.label}
              </button>
            )
          ),
        )}
      </div>
    </Modal>
  )
}

function Notice({ note }: { note: Note }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => shows(ref.current!), [])
  return (
    <div ref={ref} className="toast">
      <span>{note.text}</span>
      {note.undo && <button onClick={note.undo}>{t("undo")}</button>}
    </div>
  )
}

/** The questions, menus and notices of `lib/dialog.ts`. */
export function Dialogs() {
  const dialog = dialogs.use()
  const menu = menus.use()
  const said = useSaid()
  return (
    <>
      {menu && <MenuList key={menu.id} menu={menu} />}
      {dialog && <Question key={dialog.id} dialog={dialog} />}
      <div role="status">{said && <Notice key={said.id} note={said} />}</div>
    </>
  )
}
