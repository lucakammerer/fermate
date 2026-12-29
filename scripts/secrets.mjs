/** Looks for keys, private paths and addresses in every file of the repository, and in the text of every commit with --history. */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 })

const rules = {
  "private key": /-----BEGIN [A-Z ]*PRIVATE KEY/,
  "key of Amazon": /\b(AKIA|ASIA)[0-9A-Z]{16}\b/,
  "token of GitHub": /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{50,})/,
  "key of an AI service": /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{20,}/,
  "key of Stripe": /\b[rs]k_(live|test)_[A-Za-z0-9]{16,}|\bwhsec_[A-Za-z0-9]{20,}/,
  "key of Google": /\bAIza[0-9A-Za-z_-]{35}/,
  "token of Slack": /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  "token of npm": /\bnpm_[A-Za-z0-9]{36}/,
  "token of Coolify": /\b\d{1,3}\|[A-Za-z0-9]{40,}/,
  "web token": /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}/,
  "login in an address": /\b[a-z]+:\/\/[^\s/:@"'`$<]+:[^\s/@"'`$<{]+@/,
  "value of a secret": /(secret|token|passw(or)?d|api_?key)["']?\s*[:=]\s*["'`]?(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{24,}/i,
  "folder of a person": /(\/Users|\/home)\/(?!you\b|runner\b|node\b)[a-z][\w.-]+/,
  "address of a computer": /\b(?!0\.|127\.|10\.|1\.2\.3\.4|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|255\.)\d{1,3}(\.\d{1,3}){3}\b(?!\/\d|[\w.-]*")/,
  "mail address": /\b(?!you@|git@)[\w.+-]{2,}@(?!example\.|example\b)[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|de|org|net|io|dev|me|eu)\b/i,
}
/** What may stand there: the imprint of the website, the address of the commits, one inside Docker and a made up mail address that older tests used. */
const known = [/\b172\.18\.0\.2\b/g, /kontakt@lucakammerer\.de/g, /\binfo@cell\.com\b/g, /\d+\+\w+@users\.noreply\.github\.com/g]

const found = []
const look = (place, text) =>
  text.split("\n").forEach((line, i) => {
    const rest = known.reduce((s, k) => s.replace(k, ""), line)
    for (const [name, rule] of Object.entries(rules)) if (rule.test(rest)) found.push(`${place}:${i + 1} ${name}`)
  })

const files = git("ls-files", "-z").split("\0").filter(Boolean)
for (const file of files) {
  if (/(^|\/)(\.env(\..*)?|id_[a-z0-9]+|.*\.(pem|p12|key|sqlite|db))$/.test(file)) found.push(`${file} does not belong here`)
  if (/(^|\/)(pnpm-lock\.yaml|Cargo\.lock)$/.test(file)) continue
  // Bytes stay bytes, so that texts in pictures and PDFs count too.
  look(file, readFileSync(file, "latin1"))
}
const commits = process.argv.includes("--history") ? git("rev-list", "--all").split("\n").filter(Boolean) : []
for (const commit of commits) look(`commit ${commit.slice(0, 9)}`, git("show", "--format=%an %ae%n%B", "--unified=0", "--diff-filter=AM", commit, "--", ".", ":!pnpm-lock.yaml", ":!Cargo.lock"))

if (found.length) {
  console.error(found.join("\n"))
  process.exit(1)
}
console.log(`Nothing found in ${files.length} files${commits.length ? ` and ${commits.length} commits` : ""}`)
