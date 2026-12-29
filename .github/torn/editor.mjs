// Saves like Obsidian: reads the note, empties it and writes the text a little later, a long one in parts.
import { closeSync, openSync, readFileSync, writeSync } from "node:fs"
import { performance } from "node:perf_hooks"

const sleep = (ms) => {
  if (ms > 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms - 1)
}
const now = () => performance.timeOrigin + performance.now()
process.on("message", ({ note, line, delay, gap, parts }) => {
  const wait = (ms) => {
    const end = performance.now() + ms
    sleep(ms)
    while (performance.now() < end);
  }
  wait(delay)
  const text = readFileSync(note, "utf8") + line
  const start = now()
  const file = openSync(note, "w")
  let [last, pause] = [start, 0]
  const size = Math.ceil(text.length / parts)
  for (let i = 0; i < parts; i++) {
    wait(gap / parts)
    writeSync(file, text.slice(i * size, (i + 1) * size))
    pause = Math.max(pause, now() - last)
    last = now()
  }
  closeSync(file)
  process.send({ start, end: now(), pause })
})
