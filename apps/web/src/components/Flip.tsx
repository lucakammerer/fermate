import { Component, type ReactNode, createRef } from "react"
import { flip, placesIn } from "../lib/motion"

/** A list whose rows slide to their new places when `of` changes. Each row has its own name in `data-flip`. */
export class Flip extends Component<{ of: unknown; className?: string; children: ReactNode }> {
  private root = createRef<HTMLDivElement>()
  // Only a class is asked while the old places still can be seen.
  getSnapshotBeforeUpdate(before: { of: unknown }) {
    return before.of === this.props.of ? null : placesIn(this.root.current!)
  }
  componentDidUpdate(_before: unknown, _state: unknown, places: Map<string, DOMRect> | null) {
    if (places?.size) flip(this.root.current!, places)
  }
  render() {
    return (
      <div ref={this.root} className={this.props.className}>
        {this.props.children}
      </div>
    )
  }
}
