/** Settings for the next visit. A browser without room for them only forgets, everything else goes on. */
export function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // No room.
  }
}
