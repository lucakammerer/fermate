import type { Course } from "@fermate/core"
import type { Place } from "../editor/preview"
import { api } from "./api"
import { ask, askPlace, say, sure, tell } from "./dialog"
import { yaml } from "./drafts"
import { useI18n } from "./i18n"
import { base } from "./base"
import { parse, tabs, withSide } from "./tabs"
import { drafts } from "./unsaved"
import { folderOf, nameOf, notePath, titleOf, useVault } from "./vault"

let fresh: string | undefined
/** True once for a note that was just made. Its editor takes the focus, so that the first words go into it. */
export const takeFresh = (path: string): boolean => fresh === path && ((fresh = undefined), true)

const failed = (e: Error) => (tell(e), null)

/** What can be done with notes, folders and courses, with the questions that belong to it. */
export function useActions() {
  const { t } = useI18n()
  const { files, courses, refresh, movePins } = useVault()

  const follow = (to: (path: string) => string | null) => {
    tabs.moved(to)
    movePins(to)
    refresh()
  }
  const show = (path: string, place: Place = "here") => {
    fresh = path
    refresh()
    const href = base + notePath(path)
    if (place === "tab") tabs.open(href)
    else tabs.go(place === "side" ? withSide(tabs.href, path) : href)
  }
  const places = (value: string) => {
    const folders = files.filter((f) => f.kind !== "asset").map((f) => folderOf(f.path))
    const others = [...new Set(folders)].filter((dir) => dir && !courses.some((c) => c.id === dir)).sort()
    const options = [["", t("notes")] as const, ...courses.filter((c) => c.id).map((c) => [c.id, c.title] as const), ...others.map((dir) => [dir, dir] as const)]
    return options.length > 1 ? { label: t("place"), value, options } : undefined
  }

  const moveTo = async (path: string, to: string) => {
    const r = await drafts.rename(path, to).catch(failed)
    if (r) follow((p) => (p === path ? r.path : p))
    return r?.path
  }

  const createNote = async (name: string, folder = "", place?: Place) => {
    const path = [name.includes("/") ? "" : folder, name.replace(/\.md$/i, "")].filter(Boolean).join("/")
    const r = await api.create(path, `# ${nameOf(path)}\n\n`).catch(failed)
    if (r) show(r.path, place)
  }

  return {
    createNote,
    async newNote(folder = "", place?: Place) {
      const r = await askPlace({ title: t("newNote"), label: t("name"), places: places(folder), action: t("create") })
      if (r) await createNote(r.name, r.place, place)
    },
    async newCourse() {
      const name = await ask({ title: t("newCourse"), text: t("newCourseText"), label: t("name"), action: t("create") })
      if (!name) return
      const r = await api.create(`${name}/course.md`, `---\ntitle: ${yaml(name)}\nexam_mode: true\n---\n# ${name}\n\n`).catch(failed)
      if (!r) return
      refresh()
      // The date of the exam is what a new course needs next.
      tabs.go(`${base}/courses?course=${encodeURIComponent(folderOf(r.path))}`)
    },
    async today(place?: Place) {
      const r = await api.daily().catch(failed)
      if (r) show(r.path, place)
    },
    async capture(text: string) {
      if (!(await api.append("Inbox.md", `- ${text}`).catch(failed))) return
      refresh()
      say(t("captured"))
    },
    /** The name on the screen is the title in the note. The file and the title both get the new one. */
    async rename(path: string) {
      const old = titleOf(files, path)
      const name = await ask({ title: t("rename"), label: t("name"), value: old, action: t("rename") })
      if (!name || name === old) return
      const file = nameOf(path)
      const to = name.includes("/") ? name : [folderOf(path), file.includes(old) ? file.replace(old, () => name) : name].filter(Boolean).join("/")
      const now = to === path.replace(/\.md$/i, "") ? path : await moveTo(path, to)
      if (now) await drafts.retitle(now, old, nameOf(name)).catch(tell)
    },
    async move(path: string) {
      const r = await askPlace({ title: t("moveTitle", { name: titleOf(files, path) }), places: places(folderOf(path)), action: t("move") })
      if (r && r.place !== folderOf(path)) await moveTo(path, [r.place, path.split("/").pop()].filter(Boolean).join("/"))
    },
    /** For dropping a file on a folder. */
    async moveInto(path: string, folder: string) {
      if (folder !== folderOf(path)) await moveTo(path, [folder, path.split("/").pop()].filter(Boolean).join("/"))
    },
    async remove(path: string) {
      if (!(await sure({ title: t("deleteTitle", { name: titleOf(files, path) }), text: t("deleteText"), action: t("delete"), danger: true }))) return
      const name = titleOf(files, path)
      const wasOpen = tabs.state.tabs.some((x) => parse(x.href).file === path)
      const old = await drafts.trash(path).catch(failed)
      if (!old) return
      follow((p) => (p === path ? null : p))
      say(t("deleted", { name }), () => void api.create(path, old.content).then(() => (refresh(), wasOpen && tabs.open(base + notePath(path))), tell))
    },
    async renameFolder(dir: string, course?: Course) {
      const old = course?.title ?? nameOf(dir)
      const name = await ask({ title: t("rename"), label: t("name"), value: old, action: t("rename") })
      if (!name || name === old) return
      const to = name.includes("/") ? name : [folderOf(dir), name].filter(Boolean).join("/")
      if (to !== dir) {
        if (!(await drafts.renameFolder(dir, to).catch(failed))) return
        follow((p) => (p.startsWith(`${dir}/`) ? to + p.slice(dir.length) : p))
      }
      if (course) await drafts.retitle(`${to}/${nameOf(course.path)}.md`, old, nameOf(name)).catch(tell)
    },
  }
}
