import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'

/**
 * Reloads all dashboard data as soon as the server's settings revision changes, so an admin change shows
 * up within one kiosk-state poll instead of after the slowest widget interval. The first defined value
 * is only remembered; undefined (not loaded, failed) neither counts as a change nor forgets the old value.
 */
export function useRefreshOnSettingsChange(revision: string | undefined) {
  const queryClient = useQueryClient()
  const seen = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (revision === undefined) return
    const previous = seen.current
    seen.current = revision
    if (previous !== undefined && previous !== revision) {
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] })
    }
  }, [revision, queryClient])
}
