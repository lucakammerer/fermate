import { startUrls } from "../../packages/core/src/start"
import react from "@vitejs/plugin-react"
import { type Plugin, defineConfig } from "vite"
import brand from "../../brand.json"

process.env.VITE_APP_NAME = brand.name

const file = "manifest.webmanifest"
const manifest = JSON.stringify({
  name: brand.name,
  short_name: brand.name,
  start_url: ".",
  display: "standalone",
  background_color: "#efeeec",
  theme_color: "#efeeec",
  icons: [
    { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
})

/** The manifest has the name of the app in it, so it is made and no file in `public`. */
const webmanifest: Plugin = {
  name: "webmanifest",
  configureServer: (server) => void server.middlewares.use(`/${file}`, (_, res) => res.setHeader("Content-Type", "application/manifest+json").end(manifest)),
  generateBundle() {
    this.emitFile({ type: "asset", fileName: file, source: manifest })
  },
}

const api = process.env.FERMATE_API ?? "http://127.0.0.1:4748"

/** The first data of a page, as the server puts them in. */
const start: Plugin = {
  name: "start",
  apply: "serve",
  async transformIndexHtml(_, { originalUrl = "/" }) {
    const { pathname, search } = new URL(originalUrl, api)
    const data: Record<string, unknown> = {}
    await Promise.all(
      startUrls(pathname, search).map(async (url) => {
        const res = await fetch(api + url).catch(() => undefined)
        if (res?.ok) data[url] = await res.json()
      }),
    )
    return [{ tag: "script", attrs: { type: "application/json", id: "start" }, children: JSON.stringify(data).replaceAll("<", "\\u003c"), injectTo: "head" }]
  },
}

/** Vite drops `blocking` from the script of the app, and it does not know that a note needs the code of its view for the first frame. */
const whole: Plugin = {
  name: "whole",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler(html, { bundle = {} }) {
      const note = Object.values(bundle).find((x) => x.type === "chunk" && x.facadeModuleId?.endsWith("/pages/Note.tsx"))
      if (note?.type !== "chunk") throw new Error("there is no file for pages/Note.tsx")
      const parts = note.imports.map((x) => `<link rel="modulepreload" crossorigin href="/${x}">`).join("")
      const script = `${parts}<script type="module" blocking="render" crossorigin src="/${note.fileName}">`
      return html
        .replace('<script type="module"', '<script type="module" blocking="render"')
        .replace("</head>", () => `  <script>if (/\\/note\\//.test(location.pathname)) document.write('${script}<\\/script>')</script>\n  </head>`)
    },
  },
}

export default defineConfig({
  plugins: [react(), webmanifest, start, whole],
  server: { port: 5173, proxy: { "/api": api, "/mcp": api } },
  // The page is changed by a server that has the app below /demo. The other files find each other wherever they are.
  experimental: { renderBuiltUrl: (_, { hostType }) => (hostType === "html" ? undefined : { relative: true }) },
  build: { chunkSizeWarningLimit: 1500 },
})
