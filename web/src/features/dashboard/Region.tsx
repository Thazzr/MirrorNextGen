import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { resolveWidget, type Region as RegionName } from '../modules/widgets.ts'
import { RegionWidthContext } from './regionWidth.ts'

/** The widgets of one region in order; `keys` are already known ones, an empty region renders nothing. */
export function Region({ name, keys }: { name: RegionName; keys: string[] }) {
  if (keys.length === 0) return null
  return <RegionBox name={name} keys={keys} />
}

function RegionBox({ name, keys }: { name: RegionName; keys: string[] }) {
  const ref = useRef<HTMLDivElement>(null)
  // Unzoomed content width (no padding); unknown before the first measurement and where no observer exists.
  const [width, setWidth] = useState<number>()
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const next = entries[entries.length - 1]?.contentRect.width
      if (next && next > 0) setWidth(next)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  // Every widget zooms by "region width / its reference width" (see --region-width in the module stylesheets).
  const style = width === undefined ? undefined : ({ '--region-width': String(width) } as CSSProperties)
  return (
    <div className={`mirror-region mirror-region--${name}`} data-region={name} ref={ref} style={style}>
      <RegionWidthContext.Provider value={width}>
        {keys.map((key) => {
          const found = resolveWidget(key)
          if (!found) return null
          return found.instanceId === undefined ? (
            <found.Widget key={key} region={name} />
          ) : (
            <found.Widget key={key} region={name} instanceId={found.instanceId} />
          )
        })}
      </RegionWidthContext.Provider>
    </div>
  )
}
