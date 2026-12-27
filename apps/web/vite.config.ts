import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4748", "/mcp": "http://127.0.0.1:4748" } },
  // The page is changed by a server that has the app below /app. The other files find each other wherever they are.
  experimental: { renderBuiltUrl: (_, { hostType }) => (hostType === "html" ? undefined : { relative: true }) },
  build: { chunkSizeWarningLimit: 1500 },
})
