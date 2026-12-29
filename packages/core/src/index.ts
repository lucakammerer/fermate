import brand from "../../../brand.json"

export * from "./markdown"
export * from "./cards"
export * from "./edit"
export * from "./import"
export * from "./schedule"
export * from "./stats"
export * from "./course"
export * from "./start"
export * from "./types"

/** What users call the app. It stands only in brand.json, which Rust and the builds read too. */
export const APP_NAME = brand.name
