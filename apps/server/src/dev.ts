import type { AddressInfo } from "node:net"
import { resolve } from "node:path"
import { APP_NAME } from "@gyrus/core"
import { Vault } from "@gyrus/core/node"
import { startServer } from "./index"

const vault = await Vault.open(resolve(process.env.GYRUS_VAULT ?? "../../.run/demo-vault"), { watch: true })
const server = await startServer({ vault, port: Number(process.env.PORT ?? 4748) })
console.log(`${APP_NAME} on http://127.0.0.1:${(server.address() as AddressInfo).port} (vault ${vault.root})`)
