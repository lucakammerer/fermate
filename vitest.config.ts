import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["{apps,packages,plugins}/*/src/**/*.test.ts", "apps/web/site/*.test.ts"],
    testTimeout: 20000,
    // Without this an imported stylesheet is empty.
    css: true,
  },
})
