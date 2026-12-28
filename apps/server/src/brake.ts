import type { HttpBindings } from "@hono/node-server"
import type { Context, MiddlewareHandler } from "hono"

const MAX_WRONG = 10
const WAIT_MS = 60_000

/** Where a request comes from. A proxy writes what it sees at the end of the header; what comes before that can be made up. */
const address = (c: Context) =>
  c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ?? (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress ?? ""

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
