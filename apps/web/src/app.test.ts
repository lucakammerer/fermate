import { readFileSync } from "node:fs"
import { expect, test } from "vitest"

const css = readFileSync(new URL("./app.css", import.meta.url), "utf8")

/** The two hex values of a colour, for light and dark. */
const colour = (name: string): string[] => new RegExp(`--${name}: light-dark\\((#\\w{6}), (#\\w{6})\\)`).exec(css)!.slice(1)
const luminance = (hex: string) =>
  [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255
    return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  }, 0)

test("words can be read on every ground, in light and dark", () => {
  const everywhere = ["frame", "panel", "soft", "tint"]
  // Only code has green words.
  for (const [words, grounds] of Object.entries({ ink: everywhere, mute: everywhere, accent: everywhere, red: everywhere, ok: ["panel", "soft"] }))
    for (const ground of grounds)
      for (const mode of [0, 1]) {
        const [low, high] = [luminance(colour(words)[mode]), luminance(colour(ground)[mode])].sort((a, b) => a - b)
        expect((high + 0.05) / (low + 0.05), `${words} on ${ground}, ${mode ? "dark" : "light"}`).toBeGreaterThanOrEqual(4.5)
      }
})
