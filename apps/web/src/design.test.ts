import { expect, it } from "vitest"
import css from "./design.css?raw"

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}

it.each([["fermate", 0], ["fermate", 1], ["folder", 0], ["folder", 1]] as const)("text can be read on every ground (%s, theme %i)", (app, theme) => {
  const own = css.match(new RegExp(`\\[data-app="${app}"\\] \\{.*`))![0]
  const color = Object.fromEntries([...(css + own).matchAll(/--([\w-]+): light-dark\((#\w{6}), (#\w{6})\)/g)].map((m) => [m[1], m[2 + theme]]))
  // The last hue in the file is that of the other app, so the own one is read again behind it.
  const read = [["ink", "panel"], ["ink", "soft"], ["ink", "tint"], ["ink", "frame"], ["mute", "panel"], ["mute", "soft"], ["mute", "tint"], ["frame-mute", "frame"], ["bad", "panel"], ["bad", "tint"], ["on-bad", "bad"]]
  expect(read.filter(([text, ground]) => !(contrast(color[text], color[ground]) >= 4.5))).toEqual([])
  // Marks like the arrow of a card and the bar need less.
  expect(contrast(color.accent, color.panel)).toBeGreaterThan(3)
  expect(contrast(color.accent, color.tint)).toBeGreaterThan(3)
})
