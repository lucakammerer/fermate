import js from "@eslint/js"
import tseslint from "typescript-eslint"
import reactHooks from "eslint-plugin-react-hooks"

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "plugins/obsidian/main.js", "demo-vault/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: { ...reactHooks.configs.recommended.rules, "react-hooks/set-state-in-effect": "off" },
  },
  {
    files: ["apps/web/public/sw.js"],
    languageOptions: { globals: { self: "readonly", caches: "readonly", fetch: "readonly", Response: "readonly", location: "readonly", URL: "readonly" } },
  },
  {
    files: ["apps/web/site/public/head.js"],
    languageOptions: { globals: { document: "readonly", localStorage: "readonly", sessionStorage: "readonly", location: "readonly", matchMedia: "readonly", addEventListener: "readonly", innerWidth: "readonly", innerHeight: "readonly" } },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly", localStorage: "readonly", window: "readonly", document: "readonly", fetch: "readonly" } },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
)
