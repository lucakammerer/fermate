import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef } from "react"
import { useActions } from "../lib/actions"
import type { Draft } from "../lib/drafts"
import { useI18n } from "../lib/i18n"
import { renderInline } from "../lib/render"
import { drafts, leaveTitle, takeTitle } from "../lib/unsaved"

/** The title of a note, as a line to write in. The note follows every key, so that nothing is lost, and its file when the title is done. */
export function Title({ title, draft, onDown }: { title: string; draft: Draft | null; onDown: () => void }) {
  const { t } = useI18n()
  const { retitled } = useActions()
  const line = useRef<HTMLSpanElement>(null)
  /** What the title was when somebody began to type, and what it is by now. */
  const typing = useRef<{ from: string; now: string } | null>(null)
  /** The name that the file is getting. */
  const renaming = useRef<Parameters<typeof leaveTitle>[0] | null>(null)
  const isLeft = useRef(false)
  const props = useRef({ title, draft, retitled })
  useEffect(() => {
    props.current = { title, draft, retitled }
  })

  const show = (text: string) => void (line.current!.innerHTML = renderInline(text))
  useLayoutEffect(() => {
    if (!typing.current) show(title)
  }, [title])

  const write = (now: string) => {
    const { draft } = props.current
    if (!typing.current || !draft || now === typing.current.now) return
    void drafts.retitle(draft.path, typing.current.now, now)
    typing.current.now = now
  }
  const finish = useCallback(() => {
    // Firefox takes the focus away from a page that goes.
    if (isLeft.current) return
    const { draft, retitled } = props.current
    const { from, now } = typing.current ?? { from: "", now: "" }
    if (!now) write(from)
    typing.current = null
    if (line.current) show(now || from)
    if (!draft || !now || now === from) return
    renaming.current = { path: draft.path, from, now }
    void retitled(draft.path, from, now).finally(() => (renaming.current = null))
  }, [])
  useEffect(() => {
    // A file is not renamed by a page that goes: a reload would look for it at its old path.
    const leave = () => {
      isLeft.current = true
      const { from, now } = typing.current ?? { from: "", now: "" }
      const { draft } = props.current
      if (draft && now && now !== from) leaveTitle({ path: draft.path, from, now })
      else if (renaming.current) leaveTitle(renaming.current)
    }
    const comeBack = (e: PageTransitionEvent) => {
      isLeft.current = false
      if (e.persisted) takeTitle()
    }
    window.addEventListener("pagehide", leave)
    window.addEventListener("pageshow", comeBack)
    return () => {
      window.removeEventListener("pagehide", leave)
      window.removeEventListener("pageshow", comeBack)
      finish()
    }
  }, [finish])

  const onFocus = () => {
    typing.current ??= { from: title, now: title }
    const el = line.current!
    if (el.textContent === title && !el.firstElementChild) return
    // A formula is typed as it is written.
    el.textContent = title
    window.getSelection()?.selectAllChildren(el)
    window.getSelection()?.collapseToEnd()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === "Escape" && typing.current) {
      write(typing.current.from)
      line.current!.textContent = typing.current.from
    } else if (e.key === "Enter" || e.key === "ArrowDown") onDown()
    else return
    e.preventDefault()
  }

  return (
    <h1 className="title">
      <span ref={line} role="textbox" aria-label={t("title")} contentEditable={draft && !draft.theirs ? "plaintext-only" : false} suppressContentEditableWarning spellCheck={false} enterKeyHint="done" onFocus={onFocus} onBlur={finish} onInput={() => write(line.current!.textContent.replace(/\s+/g, " ").trim())} onKeyDown={onKeyDown} />
    </h1>
  )
}
