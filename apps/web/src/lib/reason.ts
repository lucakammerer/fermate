import { ApiError } from "./api"
import type { T } from "./i18n"

/** In words that help. The server and the browser have their own, in English. */
export function reason(error: Error, t: T): string {
  if (!(error instanceof ApiError)) return t("noAnswer")
  if (error.status === 409 || error.message.endsWith("already exists")) return t("taken")
  if (error.message === "demo_limit") return t("demoLimit")
  if (error.message === "demo_busy") return t("demoBusy")
  return error.message
}
