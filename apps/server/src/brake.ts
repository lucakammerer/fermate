import { createHash, timingSafeEqual } from "node:crypto"
import { BlockList, isIPv6 } from "node:net"
import { APP_NAME } from "@fermate/core"
import type { HttpBindings } from "@hono/node-server"
import type { Context, MiddlewareHandler } from "hono"
import { auth } from "hono/utils/basic-auth"

const MAX_WRONG = 10
/** Of all behind one proxy or in one IPv6 network. */
const MAX_WRONG_TOGETHER = 100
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
function origin(c: Context): { proxy: string; visitor: string } {
  const peer = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress
  const written = !peer || isIn(near, peer) ? c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() : undefined
  const seen = written ?? peer ?? ""
  const visitor = c.req.header("cf-connecting-ip")
  return { proxy: (written && peer) ?? "", visitor: network(visitor && isIn(cloudflare, seen) ? visitor : seen) }
}

export const address = (c: Context) => origin(c).visitor

const isSame = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest())

/**
 * Asks for the password, or on `/mcp` for the token if there is one. After ten wrong logins an address has to wait for the rest of the minute.
 * A computer that is taken for a proxy could make up addresses, and an IPv6 network has many, so they have a limit too. It does not count for who has already logged in from the same address, as others could lock them out.
 */
export function guard(password?: string, token?: string): MiddlewareHandler {
  const wrong = new Map<string, { count: number; until: number }>()
  const known = new Set<string>()
  return async (c, next) => {
    const isMcp = !!token && c.req.path === "/mcp"
    const expected = isMcp ? token : password
    if (!expected) return next()
    const now = Date.now()
    for (const [from, { until }] of wrong) if (until <= now) wrong.delete(from)
    const { proxy, visitor } = origin(c)
    const own = `${proxy} ${visitor}`
    const limits = new Map<string, number>()
    if (!known.has(own)) {
      if (proxy) limits.set(proxy, MAX_WRONG_TOGETHER)
      limits.set(`${proxy} ${visitor.split(":").slice(0, 3).join(":")}`, MAX_WRONG_TOGETHER)
    }
    limits.set(own, MAX_WRONG)
    const until = Math.max(...[...limits].map(([from, most]) => ((wrong.get(from)?.count ?? 0) < most ? 0 : wrong.get(from)!.until)))
    if (until) return c.text("Too many wrong logins", 429, { "Retry-After": String(Math.ceil((until - now) / 1000)) })
    const login = c.req.header("authorization")
    const given = isMcp ? /^Bearer +(.*)$/i.exec(login ?? "")?.[1] : auth(c.req.raw)?.password
    // Nothing waits between the limit and the count, so of many guesses at once no more than the limit are looked at.
    if (given !== undefined && isSame(given, expected)) {
      known.add(own)
      return next()
    }
    if (login) for (const from of limits.keys()) wrong.set(from, { count: (wrong.get(from)?.count ?? 0) + 1, until: wrong.get(from)?.until ?? now + WAIT_MS })
    return c.text("Unauthorized", 401, { "WWW-Authenticate": `${isMcp ? "Bearer" : "Basic"} realm="${APP_NAME}"` })
  }
}
