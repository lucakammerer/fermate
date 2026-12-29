import { existsSync } from "node:fs"
import { type CardRow, findDelimiter, hasCloze, maskInline, newBlockId, parseCards } from "@fermate/core"
import type { Vault } from "@fermate/core/node"

export type CardInput = { front: string; back?: string; type?: "basic" | "reverse" | "concept" | "descriptor" | "cloze" | "multiline" }

export class CardError extends Error {}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim()
const asCode = (text: string) => `\`${text.replace(/`/g, "'")}\``

/** Text in which `std::vector`, `a >> b` or `{{ name }}` makes no card, because it is code. */
export function literal(text: string): string {
  const syntax = maskInline(text).matchAll(/(?<![^\s\p{Cc}*])[^\s\p{Cc}*]*(?:>>|<<|<>|::|;;|\{\{[^\p{Cc}]{0,1000}?\}\}|\{\{)[^\s\p{Cc}*]*?(?=[.,?!:]?(?:[\s\p{Cc}*]|$))/gu)
  let out = ""
  let at = 0
  for (const m of syntax) {
    const end = m.index + m[0].length
    out += text.slice(at, m.index) + asCode(text.slice(m.index, end))
    at = end
  }
  out += text.slice(at)
  return findDelimiter(out) || hasCloze(out) ? asCode(text) : out
}

/** At the end of a block the exponent in `x ^2` would be its id. */
const withoutId = (text: string) => text.replace(/(?<=\s)\^[A-Za-z0-9-]+$/, (id) => asCode(id))

const DELIMS = { basic: ">>", reverse: "<>", concept: "::", descriptor: ";;" }

/** Throws a `CardError` if there is nothing to ask. */
export function cardMarkdown(card: CardInput, id = newBlockId()): string {
  const type = card.type ?? (card.back?.trim() ? "basic" : "cloze")
  const front = oneLine(card.front)
  const back = card.back ?? ""
  const items = back.split(/\r?\n/).map((l) => l.replace(/^\s*[-*]\s+/, "").trim()).filter(Boolean)
  // A lone backtick or dollar sign can pair with one on the other side and hide the delimiter.
  for (const text of [literal, asCode]) {
    const list = items.map((l) => `\n  - ${withoutId(text(l))}`).join("")
    let line = `- ${front} ^${id}${list}`
    if (type === "multiline") line = `- ${text(front)} >>> ^${id}${list}`
    else if (type !== "cloze") line = `- ${text(front)} ${DELIMS[type]} ${text(oneLine(back))} ^${id}`

    const made = parseCards("", line)
    const isAsked = type === "cloze" ? made[0]?.kind === "cloze" : front && back.trim() && made[0]?.front.endsWith(text(front))
    if (isAsked && made.every((c) => c.blockId === id)) return line
  }
  throw new CardError(`"${front}" makes no card. It needs a back, or for a cloze {{braces}} around what is hidden, and no comment that hides them.`)
}

/** Adds the cards to the end of a note, which is created if it is missing. */
export async function addCards(vault: Vault, path: string, cards: CardInput[], heading?: string): Promise<{ path: string; cards: CardRow[] }> {
  const target = vault.canonical(/\.md$/i.test(path) ? path : `${path}.md`)
  const ids = cards.map(() => newBlockId())
  const body = cards.map((c, i) => cardMarkdown(c, ids[i])).join("\n")
  const markdown = heading ? `\n## ${withoutId(literal(oneLine(heading)))}\n\n${body}` : body
  const before = existsSync(vault.abs(target)) ? vault.read(target).content : ""
  const made = new Set(parseCards(target, `${before}\n${markdown}`).map((c) => c.blockId))
  if (!ids.every((id) => made.has(id))) throw new CardError(`Cards at the end of ${target} would not count. Either code there is not closed, or the note is a template.`)
  await vault.append(target, markdown)
  return { path: target, cards: vault.cards().filter((c) => c.blockId && ids.includes(c.blockId)) }
}
