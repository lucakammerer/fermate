import { type ComponentType, useEffect, useState } from "react"
import { Wait } from "./Wait"

/** A view whose code comes in a file of its own. Once `load` is through, it is there in the first frame, which `lazy` is not. */
function later<P extends object>(get: () => Promise<{ default: ComponentType<P> }>) {
  let View: ComponentType<P> | undefined
  const load = async () => {
    View ??= (await get()).default
  }
  function Later(props: P) {
    const [, setLoaded] = useState(false)
    useEffect(() => {
      if (!View) void load().then(() => setLoaded(true))
    }, [])
    return View ? <View {...props} /> : <Wait />
  }
  return Object.assign(Later, { load })
}

export const Note = later(() => import("../pages/Note"))
export const Pdf = later(() => import("../pages/Pdf"))
