import { Thumb } from "./Thumb"

/** One of a few, side by side. */
export function Pick<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: readonly (readonly [value: T, name: string])[]; onPick: (value: T) => void }) {
  return (
    <div className="pick" role="group" aria-label={label}>
      {options.map(([v, name]) => (
        <button key={v} aria-pressed={v === value} onClick={() => onPick(v)}>
          {v === value && <Thumb group={`pick ${label}`} />}
          {name}
        </button>
      ))}
    </div>
  )
}
