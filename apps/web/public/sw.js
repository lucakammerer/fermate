const CACHE = "fermate-v4"
// "/" or "/demo/"
const ROOT = new URL("./", location).pathname

/** Keeps the page of the app for a start without a connection. The answers that the server put into it would be old by then, and they are private. */
async function keepPage(res) {
  const page = (await res.text()).replace(/<script[^>]* id="start">.*?<\/script>/s, "")
  // The website and the demo can lie at the same address.
  if (!page.includes('id="root"') || page.includes(" data-demo")) return
  const cache = await caches.open(CACHE)
  await cache.put("index.html", new Response(page, { headers: res.headers }))
}

self.addEventListener("install", (e) => {
  // What a closing page sends gets lost on its way through here, so browsers that can leave the API alone.
  e.addRoutes?.({ condition: { urlPattern: { pathname: `${ROOT}api/*` } }, source: "network" })
  e.waitUntil(Promise.all([caches.open(CACHE).then((c) => c.addAll(["manifest.webmanifest", "icon.svg"])), fetch("./").then((res) => res.ok && keepPage(res))]))
  self.skipWaiting()
})

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))))
  self.clients.claim()
})

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith(`${ROOT}api/`) || url.pathname.startsWith(`${ROOT}mcp`)) return
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request).then(
        (res) => {
          if (res.ok && res.headers.get("Content-Type")?.startsWith("text/html")) e.waitUntil(keepPage(res.clone()))
          return res
        },
        () => caches.match("index.html"),
      ),
    )
    return
  }
  e.respondWith(
    caches.match(e.request).then(
      (hit) =>
        hit ||
        fetch(e.request).then((res) => {
          if (res.ok && url.pathname.startsWith(`${ROOT}assets/`)) {
            const copy = res.clone()
            caches.open(CACHE).then((c) => c.put(e.request, copy))
          }
          return res
        }),
    ),
  )
})
