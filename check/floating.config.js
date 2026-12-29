import tseslint from "typescript-eslint"
export default tseslint.config({
  files: ["apps/server/src/**/*.ts", "packages/*/src/**/*.ts", "plugins/*/src/**/*.ts", "scripts/*.ts"],
  extends: [tseslint.configs.base],
  linterOptions: { reportUnusedDisableDirectives: false },
  languageOptions: { parserOptions: { projectService: { allowDefaultProject: ["scripts/*.ts"] }, tsconfigRootDir: import.meta.dirname + "/.." } },
  rules: { "@typescript-eslint/no-floating-promises": "error", "@typescript-eslint/no-misused-promises": "error", "@typescript-eslint/await-thenable": "error" },
})
