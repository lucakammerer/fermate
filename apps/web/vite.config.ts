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
    { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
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

export default defineConfig({
  plugins: [react(), webmanifest],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4748", "/mcp": "http://127.0.0.1:4748" } },
  // The page is changed by a server that has the app below /app. The other files find each other wherever they are.
  experimental: { renderBuiltUrl: (_, { hostType }) => (hostType === "html" ? undefined : { relative: true }) },
  build: { chunkSizeWarningLimit: 1500 },
})
