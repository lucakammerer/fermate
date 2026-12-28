import { type KeyboardEvent, type MouseEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { ApiError } from "../lib/api"
import { type Dialog, type Menu, dialogs, menus, useSaid } from "../lib/dialog"
import { useI18n } from "../lib/i18n"

const GAP = 8

/** Everything that opens on top of the page. `at` puts it at a point, as far as it fits. */
export function Modal({ className = "dialog", label, text, at, onClose, onKeyDown, children }: { className?: string; label: string; text?: string; at?: { x: number; y: number }; onClose: () => void; onKeyDown?: (e: KeyboardEvent) => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    if (at) {
      el.style.left = `${Math.max(GAP, Math.min(at.x, innerWidth - el.offsetWidth - GAP))}px`
      el.style.top = `${Math.max(GAP, Math.min(at.y, innerHeight - el.offsetHeight - GAP))}px`
      el.style.maxHeight = `${innerHeight - 2 * GAP}px`
    }
    const first = el.querySelector<HTMLElement>("[data-first]") ?? el.querySelector<HTMLElement>("input, select, .btn:not(.alt)")
    first?.focus()
    if (first instanceof HTMLInputElement) first.select()
    // Gives the focus back to where it was, which only works while the dialog is in the page.
    return () => el.close()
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
      className={className}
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

/** The questions, menus and short words of `lib/dialog.ts`. */
export function Dialogs() {
  const dialog = dialogs.use()
  const menu = menus.use()
  const said = useSaid()
  const { t } = useI18n()
  return (
    <>
      {menu && <MenuList key={menu.id} menu={menu} />}
      {dialog && <Question key={dialog.id} dialog={dialog} />}
      <div role="status">
        {said && (
          <div className="toast">
            {said.text}
            {said.undo && <button onClick={said.undo}>{t("undo")}</button>}
          </div>
        )}
      </div>
    </>
  )
}
