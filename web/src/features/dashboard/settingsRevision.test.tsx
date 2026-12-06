import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { layoutOf } from '../../test/dashboardFixtures.ts'
import { json, mockApi } from '../../test/mockApi.ts'
import { renderWithProviders } from '../../test/renderWithProviders.tsx'
import { useRefreshOnSettingsChange } from './useRefreshOnSettingsChange.ts'

function setup() {
  const queryClient = new QueryClient()
  const spy = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  const hook = renderHook(({ revision }: { revision: string | undefined }) => useRefreshOnSettingsChange(revision), {
    wrapper,
    initialProps: { revision: undefined as string | undefined },
  })
  return { spy, ...hook }
}

describe('useRefreshOnSettingsChange', () => {
  it('only remembers the first value and ignores repeats', () => {
    const { spy, rerender } = setup()
    rerender({ revision: 'a-0' })
    rerender({ revision: 'a-0' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('invalidates the dashboard queries when the value changes', () => {
    const { spy, rerender } = setup()
    rerender({ revision: 'a-0' })
    rerender({ revision: 'a-1' })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({ queryKey: ['dashboard'] })
    rerender({ revision: 'a-1' })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('treats undefined as neither a change nor a reset', () => {
    const { spy, rerender } = setup()
    rerender({ revision: 'a-0' })
    rerender({ revision: undefined })
    rerender({ revision: 'a-0' })
    expect(spy).not.toHaveBeenCalled()
    rerender({ revision: undefined })
    rerender({ revision: 'a-1' })
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('dashboard reload on a new settings revision', () => {
  it('fetches the layout again when the kiosk state carries a new revision', async () => {
    let revision = 'r-0'
    const api = mockApi({
      'GET /api/v1/kiosk/state': () => json({ rotation: 0, output: '', testPattern: false, powerOn: true, settingsRevision: revision }),
      'GET /api/v1/dashboard/layout': () => json(layoutOf({ topLeft: ['clock'] })),
    })
    const { queryClient } = renderWithProviders('/')
    await waitFor(() => expect(api.callsTo('GET /api/v1/dashboard/layout')).toHaveLength(1))
    await queryClient.invalidateQueries({ queryKey: ['kiosk', 'state'] })
    await waitFor(() => expect(api.callsTo('GET /api/v1/kiosk/state').length).toBeGreaterThanOrEqual(2))
    expect(api.callsTo('GET /api/v1/dashboard/layout')).toHaveLength(1)

    revision = 'r-1'
    await queryClient.invalidateQueries({ queryKey: ['kiosk', 'state'] })
    await waitFor(() => expect(api.callsTo('GET /api/v1/dashboard/layout')).toHaveLength(2))
  })
})
