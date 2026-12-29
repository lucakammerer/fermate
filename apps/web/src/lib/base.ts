/** Where the app lies on its server: "" at the root, or "/demo" and "/en/demo". The server writes it into the page. */
export const base = (globalThis.document?.documentElement.dataset.base ?? "/").slice(0, -1)
