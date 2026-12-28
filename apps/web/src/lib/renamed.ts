/** What this browser kept when Fermate was called Gyrus, above all text that was not saved. */
export function takeOver(store: Storage): void {
  for (const old of Object.keys(store).filter((key) => key.startsWith("gyrus."))) {
    const key = old.replace("gyrus.", "fermate.")
    if (store.getItem(key) === null) store.setItem(key, store.getItem(old)!)
    store.removeItem(old)
  }
}

try {
  takeOver(localStorage)
} catch {
  // Without room for a second copy the old one stays.
}
