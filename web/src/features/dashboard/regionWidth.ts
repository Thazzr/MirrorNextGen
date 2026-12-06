import { createContext, useContext } from 'react'

/** Unzoomed content width of the region a widget sits in; undefined until measured. */
export const RegionWidthContext = createContext<number | undefined>(undefined)

export function useRegionWidth(): number | undefined {
  return useContext(RegionWidthContext)
}
