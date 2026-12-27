import { defineConfig } from "vite"

/** The website next to the app. All of its files are open to everyone, so they do not share a folder with those of the app. */
export default defineConfig({
  root: import.meta.dirname,
  build: {
    outDir: "../dist/site",
    emptyOutDir: true,
    // The server allows nothing inline.
    assetsInlineLimit: 0,
    modulePreload: false,
  },
})
