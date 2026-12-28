import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { Vault, setting, vaultDir } from "@fermate/core/node"

export function vaultPath(opt?: string): string {
  return resolve(opt ?? setting("VAULT") ?? process.cwd())
}

export async function openVault(opt?: string, { watch = false, addsIds = false } = {}): Promise<Vault> {
  const root = vaultPath(opt)
  if (!existsSync(root)) throw new Error(`No vault at ${root}. Run fermate init "${root}" first.`)
  // Without a name it is the current folder, which can be any other project.
  if (addsIds && !(opt ?? setting("VAULT")) && !existsSync(vaultDir(root))) {
    throw new Error(`${root} is not a vault, and this command would write card ids into its notes. Name your vault with --vault or FERMATE_VAULT, or run fermate init here first.`)
  }
  return Vault.open(root, { watch })
}
