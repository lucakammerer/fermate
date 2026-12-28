import { cpSync, existsSync, rmSync } from "node:fs"
import { build } from "esbuild"

rmSync("dist", { recursive: true, force: true })
await build({
  entryPoints: { fermate: "src/main.ts" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "dist",
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: "warning",
})
cpSync("../../demo", "dist/demo", { recursive: true })
if (existsSync("../../apps/web/dist")) cpSync("../../apps/web/dist", "dist/web", { recursive: true })
