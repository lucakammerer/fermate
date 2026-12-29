import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
const [dir, ms] = process.argv.slice(2)
const db = new DatabaseSync(join(dir, ".fermate/lock.db"))
db.exec("PRAGMA busy_timeout = 60000; BEGIN IMMEDIATE")
console.log("held")
setTimeout(() => {
  db.exec("ROLLBACK")
  console.log("free")
}, Number(ms))
