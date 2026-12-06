import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { layoutOf } from '../../test/dashboardFixtures.ts'
import { json, mockApi } from '../../test/mockApi.ts'
import { renderWithProviders } from '../../test/renderWithProviders.tsx'
import { useRefreshOnHomeAssistantChange } from './useRefreshOnHomeAssistantChange.ts'

function setup() {
  const queryClient = new QueryClient()
  const spy = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  const hook = renderHook(({ revision }: { revision: string | undefined }) => useRefreshOnHomeAssistantChange(revision), {
    wrapper,
    initialProps: { revision: undefined as string | undefined },
  })
  return { spy, ...hook }
}

describe('useRefreshOnHomeAssistantChange', () => {
  it('only remembers the first value and ignores repeats', () => {
    const { spy, rerender } = setup()
    rerender({ revision: 'h-0' })
    rerender({ revision: 'h-0' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('invalidates exactly the Zuhause and music queries on a change', () => {
    const { spy, rerender } = setup()
    rerender({ revision: 'h-0' })
    rerender({ revision: 'h-1' })
    const keys = spy.mock.calls.map((call) => call[0]?.queryKey)
    expect(keys).toEqual([['dashboard', 'homeassistant'], ['dashboard', 'music']])
    expect(keys).not.toContainEqual(['dashboard', 'weather'])
    expect(keys).not.toContainEqual(['dashboard'])
    rerender({ revision: 'h-1' })
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('treats undefined as neither a change nor a reset', () => {
    const { spy, rerender } = setup()
    rerender({ revision: 'h-0' })
    rerender({ revision: undefined })
    rerender({ revision: 'h-0' })
    expect(spy).not.toHaveBeenCalled()
    rerender({ revision: undefined })
    rerender({ revision: 'h-1' })
    expect(spy).toHaveBeenCalledTimes(2)
  })
})

describe('dashboard and the kiosk state', () => {
  it('reloads Zuhause and music, but not the layout, when only the Home Assistant revision changes', async () => {
    let revision = 'h-0'
    const api = mockApi({
      'GET /api/v1/kiosk/state': () => json({ rotation: 0, output: '', testPattern: false, powerOn: true, settingsRevision: 's', homeAssistantRevision: revision }),
      'GET /api/v1/dashboard/layout': () => json(layoutOf({ topRight: ['music'], bottomLeft: ['homeassistant'] })),
      'GET /api/v1/dashboard/music': () => json({ items: [] }),
      'GET /api/v1/dashboard/homeassistant': () => json({ error: 'x' }),
    })
    const { queryClient } = renderWithProviders('/')
    await waitFor(() => expect(api.callsTo('GET /api/v1/dashboard/music')).toHaveLength(1))
    await waitFor(() => expect(api.callsTo('GET /api/v1/dashboard/homeassistant')).toHaveLength(1))

    revision = 'h-1'
    await queryClient.invalidateQueries({ queryKey: ['kiosk', 'state'] })
    await waitFor(() => expect(api.callsTo('GET /api/v1/dashboard/music')).toHaveLength(2))
    await waitFor(() => expect(api.callsTo('GET /api/v1/dashboard/homeassistant')).toHaveLength(2))
    expect(api.callsTo('GET /api/v1/dashboard/layout')).toHaveLength(1)
  })
})
