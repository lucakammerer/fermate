import { core } from "./common.mjs"
const [tree, dir, id] = process.argv.slice(2)
const { Vault } = await core(tree)
for (let i = 0; i < 15; i++) {
  try {
    const v = await Vault.open(dir)
    await v.append("a.md", `- open ${id} ${i}`)
    console.log(`- open ${id} ${i}`)
    await v.close()
  } catch (e) {
    console.log(`error ${e.message}`)
  }
}
process.exit(0)
