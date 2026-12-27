/** Where the app lies on its server: "" or "/app". The server writes it into the page. */
export const ROOT = (globalThis.document?.documentElement.dataset.base ?? "/").slice(0, -1)
