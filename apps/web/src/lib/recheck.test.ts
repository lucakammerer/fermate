import { parseCards } from "@fermate/core"
import { expect, it } from "vitest"
import { renderInline, renderMarkdown } from "./render"

const text = (html: string) => html.replace(/<[^>]*>/g, "")

it("shows a formula, bold text and code above a card whole or not at all", () => {
  const start = "Die Dichte der Normalverteilung mit Erwartungswert und Varianz hat ihr Maximum an der Stelle des Erwartungswerts und lautet für alle reellen Zahlen, wie im zweiten Kapitel gezeigt wurde, genau "
  for (const [end, sign] of [["$f(x) = \\frac{1}{\\sigma \\sqrt{2 \\pi}} e^{-\\frac{(x - \\mu)^2}{2 \\sigma^2}}$", "$"], ["**fett und noch mehr**", "**"], ["`code und noch mehr`", "`"]]) {
    const [card] = parseCards("n.md", `- ${start}${end}\n  - Wert von $x$ ;; b`)
    expect.soft(text(renderInline(card.front)), end).not.toContain(sign)
  }
})

it("shows old tags for text in a note as before", () => {
  for (const html of ["<strike>a</strike>", "<big>a</big>", "<tt>a</tt>", "<time>a</time>", "<section>a</section>"]) expect.soft(text(renderMarkdown(`x ${html}`)).trim(), html).toBe("x a")
})
