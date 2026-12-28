import { Link } from "wouter"
import { notePath, usePlaceOf } from "../lib/vault"

export interface Line {
  path: string
  title: string
  line: number
  html: string
}

/** Lines out of several notes, each note with its own. A line leads to its place. */
export function Lines({ lines }: { lines: Line[] }) {
  const placeOf = usePlaceOf()
  const notes = new Map<string, Line[]>()
  for (const l of lines) notes.set(l.path, [...(notes.get(l.path) ?? []), l])
  return [...notes].map(([path, own]) => (
    <section key={path} className="sec lines">
      <div className="split">
        <h2>
          <Link href={notePath(path)}>{own[0].title}</Link>
        </h2>
        <span className="m fine cut">{placeOf(path)}</span>
      </div>
      {own.map((l) => (
        <Link key={l.line} href={`${notePath(path)}?line=${l.line}`} className="hit">
          <span dangerouslySetInnerHTML={{ __html: l.html }} />
        </Link>
      ))}
    </section>
  ))
}
