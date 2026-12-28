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
  const seen = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ?? (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress ?? ""
  const visitor = c.req.header("cf-connecting-ip")
  return network(visitor && cloudflare.check(seen, isIPv6(seen) ? "ipv6" : "ipv4") ? visitor : seen)
}

/** After ten wrong logins an address has to wait for the rest of the minute. */
export function brake(): MiddlewareHandler {
  const wrong = new Map<string, { count: number; until: number }>()
  return async (c, next) => {
    const [now, from] = [Date.now(), address(c)]
    for (const [other, { until }] of wrong) if (until <= now) wrong.delete(other)
    const seen = wrong.get(from)
    if (seen && seen.count >= MAX_WRONG) return c.text("Too many wrong logins", 429, { "Retry-After": String(Math.ceil((seen.until - now) / 1000)) })
    await next()
    if (c.res.status !== 401 || !c.req.header("authorization")) return
    const { count, until } = wrong.get(from) ?? { count: 0, until: now + WAIT_MS }
    wrong.set(from, { count: count + 1, until })
  }
}
