/** Lets `connected` know what a tab does, from its next page on. */
export const watch = (tab) =>
  tab.addInitScript(() => {
    const { EventSource, fetch, setTimeout } = window
    let looking = 0
    let isOpen = false
    window.isConnected = () => isOpen && !looking
    window.EventSource = class extends EventSource {
      constructor(url) {
        super(url)
        this.addEventListener("open", () => (isOpen = true))
      }
    }
    window.fetch = async (url, init) => {
      if (!String(url).includes("/api/file?")) return fetch(url, init)
      looking++
      try {
        const res = await fetch(url, init)
        await res.clone().text()
        return res
      } finally {
        setTimeout(() => looking--)
      }
    }
  })

/** When its events connect, a page looks for its note on the disk and saves what was typed by then, and the rest after that. On a slow computer `networkidle` comes before. */
export const connected = (tab) => tab.waitForFunction(() => window.isConnected())
