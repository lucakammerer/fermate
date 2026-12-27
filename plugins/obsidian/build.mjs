import { readFileSync, writeFileSync } from "node:fs"
import { build } from "esbuild"

const { id, ...manifest } = JSON.parse(readFileSync("src/manifest.json", "utf8"))
const { name } = JSON.parse(readFileSync("../../brand.json", "utf8"))
writeFileSync("manifest.json", `${JSON.stringify({ id, name, ...manifest }, null, 2)}\n`)

await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  outfile: "main.js",
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  minify: true,
  logLevel: "warning",
})
