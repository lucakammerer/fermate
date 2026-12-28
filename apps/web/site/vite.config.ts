import { defineConfig } from "vite"
import brand from "../../../brand.json"

process.env.VITE_APP_NAME = brand.name

/** The website next to the app. All of its files are open to everyone, so they do not share a folder with those of the app. */
export default defineConfig({
  root: import.meta.dirname,
  build: {
    outDir: "../dist/site",
    emptyOutDir: true,
    // The server allows nothing inline.
    assetsInlineLimit: 0,
    modulePreload: false,
    rolldownOptions: { input: ["index.html", "en.html", "datenschutz.html"].map((page) => `${import.meta.dirname}/${page}`) },
  },
})
