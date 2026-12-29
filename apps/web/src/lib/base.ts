/** Where the app lies on its server: "" at the root, or "/demo" and "/en/demo". The server writes it into the page. Keys of a storage that belong to its notes end with it. */
export const base = (globalThis.document?.documentElement.dataset.base ?? "/").slice(0, -1)
