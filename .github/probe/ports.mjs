import { createServer } from "node:net"
const listen = (server, port) => new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server.address().port)))
const freePort = async () => {
  const server = createServer()
  const port = await listen(server, 0)
  await new Promise((resolve) => server.close(resolve))
  return port
}
let same = 0
for (let i = 0; i < 5000; i++) {
  const ports = await Promise.all(Array.from({ length: 10 }, async () => (await new Promise((r) => setTimeout(r, Math.random() * 3)), freePort())))
  if (new Set(ports).size < ports.length) same++
}
console.log(`PORTS ${same} of 5000 rounds gave the same port to two of ten parts`)
