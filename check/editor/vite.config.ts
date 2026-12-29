import { defineConfig } from "vite"
process.env.VITE_APP_NAME = "Fermate"
export default defineConfig({ base: "./", build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 5000 } })
