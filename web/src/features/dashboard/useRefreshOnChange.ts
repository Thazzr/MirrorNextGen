import { useEffect, useRef } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'

/**
 * Invalidates the given queries when an opaque server revision changes. The first defined value is only
 * remembered; callers pass a constant array; undefined (not loaded, failed) neither counts as a change nor forgets the old value.
 */
export function useRefreshOnChange(revision: string | undefined, queryKeys: readonly QueryKey[]) {
  const queryClient = useQueryClient()
  const seen = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (revision === undefined) return
    const previous = seen.current
    seen.current = revision
    if (previous !== undefined && previous !== revision) {
      for (const queryKey of queryKeys) void queryClient.invalidateQueries({ queryKey })
    }
  }, [revision, queryClient, queryKeys])
}
