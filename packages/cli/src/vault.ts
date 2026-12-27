import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { Vault } from "@gyrus/core/node"

export function vaultPath(opt?: string): string {
  return resolve(opt ?? process.env.GYRUS_VAULT ?? process.cwd())
}

export async function openVault(opt?: string, { watch = false, addsIds = false } = {}): Promise<Vault> {
  const root = vaultPath(opt)
  if (!existsSync(root)) throw new Error(`No vault at ${root}. Run gyrus init "${root}" first.`)
  // Without a name it is the current folder, which can be any other project.
  if (addsIds && !(opt ?? process.env.GYRUS_VAULT) && !existsSync(join(root, ".gyrus"))) {
    throw new Error(`${root} is not a vault, and this command would write card ids into its notes. Name your vault with --vault or GYRUS_VAULT, or run gyrus init here first.`)
  }
  return Vault.open(root, { watch })
}
