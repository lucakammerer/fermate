import type { AddressInfo } from "node:net"
import { resolve } from "node:path"
import { Vault } from "@gyrus/core/node"
import { startServer } from "./index"

const vault = await Vault.open(resolve(process.env.GYRUS_VAULT ?? "../../.run/demo-vault"), { watch: true })
const server = await startServer({ vault, port: Number(process.env.PORT ?? 4748) })
console.log(`gyrus api on http://127.0.0.1:${(server.address() as AddressInfo).port} for ${vault.root}`)
