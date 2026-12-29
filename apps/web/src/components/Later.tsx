import { type ComponentType, useEffect, useState } from "react"
// Here, so that the code of a view has no file of styles to wait for. Vite asks for one only once, also if it did not arrive.
import "../pages/note.css"
import "../pages/pdf.css"
import { Wait } from "./Wait"

/** A view whose code comes in a file of its own, which calls `is` with it. From then on it is there in the first frame, which `lazy` is not. */
function later<P extends object>(get: () => Promise<unknown>) {
  let View: ComponentType<P> | undefined
  let first = () => {}
  /** `then` runs before the browser can paint. */
  const load = async (then = first) => {
    first = then
    if (!View) await get()
  }
  const is = (view: ComponentType<P>) => {
    View = view
    first()
  }
  function Later(props: P) {
    const [, setLoaded] = useState(false)
    useEffect(() => {
      if (!View) void load().then(() => setLoaded(true))
    }, [])
    return View ? <View {...props} /> : <Wait />
  }
  return Object.assign(Later, { load, is })
}

export const Note = later<{ path: string; pane?: "main" | "side" }>(() => import("../pages/Note"))
export const Pdf = later<{ path: string; pane?: "main" | "side" }>(() => import("../pages/Pdf"))
