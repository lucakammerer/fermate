/** A link to a page of a PDF that is already open beside the note only moves it there. */
type Go = (page: number) => void

const open = new Map<string, Go>()
let next: { path: string; page: number } | undefined

export function goToPage(path: string, page: number): void {
  const go = open.get(path)
  if (go) go(page)
  else next = { path, page }
}

/** Called by a PDF when its pages are there. Returns the page that was asked for before, if there was one. */
export function pdfOpened(path: string, go: Go): number | undefined {
  open.set(path, go)
  const page = next?.path === path ? next.page : undefined
  next = undefined
  return page
}

export function pdfClosed(path: string, go: Go): void {
  if (open.get(path) === go) open.delete(path)
}
