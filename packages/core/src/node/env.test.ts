import { afterEach, expect, it, vi } from "vitest"
import { setting } from "./env"

afterEach(() => vi.unstubAllEnvs())

it("reads the settings from when Fermate was called Gyrus", () => {
  vi.stubEnv("GYRUS_VAULT", "/old")
  expect(setting("VAULT")).toBe("/old")
  vi.stubEnv("FERMATE_VAULT", "")
  expect(setting("VAULT")).toBe("/old")
  vi.stubEnv("FERMATE_VAULT", "/new")
  expect(setting("VAULT")).toBe("/new")
})
