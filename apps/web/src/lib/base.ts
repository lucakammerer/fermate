/** Where the app lies on its server: "" at the root, or "/app". The server writes it into the page. */
export const base = (globalThis.document?.documentElement.dataset.base ?? "/").slice(0, -1)
