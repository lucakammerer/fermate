/** Lets `connected` know what a tab does, from its next page on. */
export const watch = (tab) =>
  tab.addInitScript(() => {
    const { BroadcastChannel, EventSource, fetch, queueMicrotask, setTimeout } = window
    let busy = 0
    let isOpen = false
    window.isConnected = () => isOpen && !busy
    window.EventSource = class extends EventSource {
      constructor(url) {
        super(url)
        this.addEventListener("open", () => (isOpen = true))
      }
    }
    window.fetch = async (url, init) => {
      if (!/\/api\/file(\?|$)/.test(url)) return fetch(url, init)
      busy++
      try {
        const res = await fetch(url, init)
        await res.clone().text()
        return res
      } finally {
        setTimeout(() => busy--)
      }
    }
    const { postMessage } = BroadcastChannel.prototype
    BroadcastChannel.prototype.postMessage = function (message) {
      if (message === "who") {
        busy++
        // This timer starts after the one of the app, which then goes on with the text of a page that is gone.
        queueMicrotask(() => setTimeout(() => busy--, 300))
      }
      postMessage.call(this, message)
    }
  })

/** When its events connect, a page looks for its note on the disk, and it saves what the page before it could not. Words typed meanwhile are saved in parts, and the last one only with the next visit if the page is closed by then. */
export const connected = (tab) => tab.waitForFunction(() => window.isConnected())
