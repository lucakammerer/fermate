import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { Vault } from "@gyrus/core/node"

export function vaultPath(opt?: string): string {
  return resolve(opt ?? process.env.GYRUS_VAULT ?? process.cwd())
}

export async function openVault(opt?: string, watch = false): Promise<Vault> {
  const root = vaultPath(opt)
  if (!existsSync(root)) throw new Error(`No vault at ${root}. Run "gyrus init ${opt ?? "."}" first.`)
  return Vault.open(root, { watch })
}
