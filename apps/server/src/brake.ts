import { BlockList, isIPv6 } from "node:net"
import type { HttpBindings } from "@hono/node-server"
import type { Context, MiddlewareHandler } from "hono"

const MAX_WRONG = 10
const WAIT_MS = 60_000

/** https://www.cloudflare.com/ips */
const cloudflare = new BlockList()
for (const range of [
  ...["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20"],
  ...["197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"],
  ...["2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"],
]) {
  const [net, bits] = range.split("/")
  cloudflare.addSubnet(net, Number(bits), isIPv6(net) ? "ipv6" : "ipv4")
}

/** A proxy runs on the same computer or in the same network. What comes straight from the internet has no proxy to write the header. */
const near = new BlockList()
for (const [net, bits] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10], ["169.254.0.0", 16]] as const) near.addSubnet(net, bits)
for (const [net, bits] of [["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) near.addSubnet(net, bits, "ipv6")

const isIn = (list: BlockList, ip: string) => list.check(ip, isIPv6(ip) ? "ipv6" : "ipv4")

/** Who has one IPv6 address has the 2^64 others next to it too. */
function network(address: string): string {
  const ip = address.replace(/^::ffff:(?=[\d.]+$)/i, "")
  if (!isIPv6(ip)) return ip
  const [head, tail] = ip.split("::").map((part) => (part ? part.split(":") : []))
  const groups = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail] : head
  return groups.slice(0, 4).join(":")
}

/**
 * Where a request comes from. A proxy writes what it sees at the end of the header; what comes before that can be made up.
 * If it sees Cloudflare, the address of the visitor is in a header of Cloudflare, which anyone else could make up as well.
 */
export function address(c: Context): string {
  const peer = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress
  const written = !peer || isIn(near, peer) ? c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() : undefined
  const seen = written ?? peer ?? ""
  const visitor = c.req.header("cf-connecting-ip")
  return network(visitor && isIn(cloudflare, seen) ? visitor : seen)
}

/** After ten wrong logins an address has to wait for the rest of the minute. */
export function brake(): MiddlewareHandler {
  const wrong = new Map<string, { count: number; until: number }>()
  return async (c, next) => {
    const [now, from] = [Date.now(), address(c)]
    for (const [other, { until }] of wrong) if (until <= now) wrong.delete(other)
    const stopped = () => {
      const { count, until } = wrong.get(from) ?? { count: 0, until: 0 }
      if (count >= MAX_WRONG) return c.text("Too many wrong logins", 429, { "Retry-After": String(Math.ceil((until - now) / 1000)) })
    }
    const before = stopped()
    if (before) return before
    await next()
    if (!c.req.header("authorization")) return
    // Of many guesses at once, only the first ten learn whether they were right.
    const after = stopped()
    if (after) {
      c.res = after
      return
    }
    if (c.res.status !== 401) return
    const { count, until } = wrong.get(from) ?? { count: 0, until: now + WAIT_MS }
    wrong.set(from, { count: count + 1, until })
  }
}
