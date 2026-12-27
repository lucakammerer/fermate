const ANSWER_MS = 300

/** Knows which other pages of this app are open in this browser. */
export class Pages {
  readonly id = Math.random().toString(36).slice(2)

  constructor(private readonly channel: BroadcastChannel) {
    channel.addEventListener("message", ({ data }: MessageEvent<string>) => {
      if (data === "who") channel.postMessage(this.id)
    })
  }

  /** The ids of the others. A page that is gone does not answer. */
  async open(): Promise<Set<string>> {
    const ids = new Set<string>()
    const add = ({ data }: MessageEvent<string>) => void ids.add(data)
    this.channel.addEventListener("message", add)
    this.channel.postMessage("who")
    await new Promise((r) => setTimeout(r, ANSWER_MS))
    this.channel.removeEventListener("message", add)
    return ids
  }
}
