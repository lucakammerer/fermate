import { cpSync, existsSync, rmSync } from "node:fs"
import { build } from "esbuild"

rmSync("dist", { recursive: true, force: true })
await build({
  // The demo data is for the container. It finds its notes in the same way as in the repository.
  entryPoints: { fermate: "src/main.ts", "scripts/demo": "../../scripts/demo.ts" },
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
cpSync("../../demo-vault", "dist/demo-vault", { recursive: true, filter: (path) => !path.includes(".fermate") })
if (existsSync("../../apps/web/dist")) cpSync("../../apps/web/dist", "dist/web", { recursive: true })
