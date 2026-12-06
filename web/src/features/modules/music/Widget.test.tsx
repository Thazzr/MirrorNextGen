import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { json, mockApi, problem } from '../../../test/mockApi.ts'
import { createQueryClient } from '../../../shared/api/queryClient.ts'
import { RegionWidthContext } from '../../dashboard/regionWidth.ts'
import { resolveWidget } from '../widgets.ts'
import { dashboardMusicQueryKey, type DashboardMusic, type MusicItem } from './api.ts'
import { MusicWidget } from './Widget.tsx'

const NOW = '2026-12-06T09:00:00Z'

const track = (over: Partial<MusicItem> = {}): MusicItem => ({
  rooms: ['Küche', 'Bad'],
  title: 'Lied A',
  artist: 'Band A',
  state: 'playing',
  kind: 'track',
  duration: 288,
  position: 60,
  positionAt: NOW,
  hasCover: false,
  ...over,
})

const dashboard = (items: MusicItem[], over: Partial<DashboardMusic> = {}): DashboardMusic => ({
  maxHeight: 720,
  refreshSeconds: 30,
  items,
  ...over,
})

function setup(data: DashboardMusic | Response) {
  return mockApi({ 'GET /api/v1/dashboard/music': () => (data instanceof Response ? data.clone() : json(data)) })
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(100))

// null renders without a measured region width (the context stays undefined).
async function renderWidget(width: number | null = 720) {
  const client = createQueryClient({ retry: false })
  const result = render(
    <QueryClientProvider client={client}>
      <RegionWidthContext.Provider value={width ?? undefined}>
        <div data-testid="host">
          <MusicWidget />
        </div>
      </RegionWidthContext.Provider>
    </QueryClientProvider>,
  )
  await settle()
  return Object.assign(result, { client })
}

/** The one-second intervals started so far, with their ids. */
function watchClock() {
  const started: unknown[] = []
  const real = globalThis.setInterval
  const set = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
    const id = real(fn, ms)
    if (ms === 1000) started.push(id)
    return id
  }) as typeof setInterval)
  const cleared = vi.spyOn(globalThis, 'clearInterval')
  return { started, cleared, restore: () => (set.mockRestore(), cleared.mockRestore()) }
}

const root = () => document.querySelector<HTMLElement>('.mirror-music')!
const tiles = () => [...document.querySelectorAll<HTMLElement>('.mirror-music__tile')]
const times = (tile: HTMLElement) => [...tile.querySelectorAll('.mirror-music__times span')].map((s) => s.textContent)

describe('music widget', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(NOW))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('is registered under the key "music"', () => {
    expect(resolveWidget('music')?.Widget).toBe(MusicWidget)
  })

  it('shows one playback large with title, artist, rooms and time bar', async () => {
    setup(dashboard([track()]))
    await renderWidget()
    const [tile] = tiles()
    expect(tile).toHaveAttribute('data-form', 'gross')
    expect(root()).toHaveAttribute('aria-label', 'Musik')
    expect(root().querySelector('h2')).toHaveTextContent('Musik')
    expect(tile.querySelector('h3')).toHaveTextContent('Lied A')
    expect(tile).toHaveTextContent('Band A')
    expect(tile.querySelector('.mirror-music__rooms')).toHaveTextContent('Küche · Bad')
    expect(tile.querySelector('.bi-volume-up')).toBeInTheDocument()
    expect(times(tile)).toEqual(['1:00', '4:48'])
    expect((tile.querySelector('.mirror-music__fill') as HTMLElement).style.width).toBe('20.8333%')
  })

  it('shows two playbacks as tall tiles', async () => {
    setup(dashboard([track(), track({ title: 'Lied B', artist: 'Band B', rooms: ['Bad'], position: 120, positionAt: undefined })]))
    await renderWidget()
    expect(tiles().map((t) => t.dataset.form)).toEqual(['hoch', 'hoch'])
    expect(tiles()[1].querySelector('h3')).toHaveTextContent('Lied B')
    expect(tiles()[1]).toHaveTextContent('Band B')
    expect(tiles()[1].querySelector('.mirror-music__rooms')).toHaveTextContent('Bad')
    expect(times(tiles()[1])).toEqual(['2:00', '4:48'])
  })

  it('gives the first of three the wide tile and the others small ones, in the order delivered', async () => {
    setup(dashboard([track({ title: 'Eins' }), track({ title: 'Zwei' }), track({ title: 'Drei' })]))
    await renderWidget()
    expect(tiles().map((t) => [t.dataset.form, t.querySelector('h3')?.textContent])).toEqual([
      ['breit', 'Eins'],
      ['klein', 'Zwei'],
      ['klein', 'Drei'],
    ])
    expect(tiles()[0].style.width).toBe('720px')
  })

  it('shows four playbacks as small tiles with their times', async () => {
    setup(dashboard([1, 2, 3, 4].map((n) => track({ title: `Lied ${n}`, position: n * 10, positionAt: undefined }))))
    await renderWidget()
    expect(tiles().map((t) => t.dataset.form)).toEqual(['klein', 'klein', 'klein', 'klein'])
    expect(tiles().map((t) => times(t)[0])).toEqual(['0:10', '0:20', '0:30', '0:40'])
    expect(tiles().every((t) => t.querySelector('.mirror-music__rooms'))).toBe(true)
  })

  it('moves the time on every second while something plays and stops when the widget goes', async () => {
    setup(dashboard([track()]))
    const view = await renderWidget()
    expect(times(tiles()[0])[0]).toBe('1:00')
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(times(tiles()[0])[0]).toBe('1:05')
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(times(tiles()[0])[0]).toBe('1:07')
    const cleared = vi.spyOn(globalThis, 'clearInterval')
    view.unmount()
    expect(cleared).toHaveBeenCalled()
    cleared.mockRestore()
    // Without the clock a later second changes nothing in the DOM (and throws no state update).
    await act(() => vi.advanceTimersByTimeAsync(3_000))
  })

  it('runs no clock when nothing plays, and the paused tile is dimmed with a frozen time', async () => {
    setup(dashboard([track({ state: 'paused' })]))
    await renderWidget()
    const intervalsBefore = vi.getTimerCount()
    const [tile] = tiles()
    expect(tile).toHaveClass('mirror-music__tile--paused')
    expect(tile).toHaveAttribute('data-state', 'paused')
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(times(tile)[0]).toBe('1:00')
    // Only React Query's refetch timer is left; no one-second clock.
    expect(vi.getTimerCount()).toBeLessThanOrEqual(intervalsBefore)
  })

  it('starts no clock for a stream without duration', async () => {
    setup(dashboard([track({ kind: 'live', duration: undefined, position: undefined, positionAt: undefined })]))
    const spy = vi.spyOn(globalThis, 'setInterval')
    await renderWidget()
    expect(spy.mock.calls.filter(([, ms]) => ms === 1000)).toHaveLength(0)
    spy.mockRestore()
  })

  it('starts the one-second clock when a track plays', async () => {
    setup(dashboard([track()]))
    const spy = vi.spyOn(globalThis, 'setInterval')
    await renderWidget()
    expect(spy.mock.calls.filter(([, ms]) => ms === 1000)).toHaveLength(1)
    spy.mockRestore()
  })

  it('shows radio with the LIVE line, the source and no time bar', async () => {
    setup(
      dashboard([
        track({
          kind: 'live',
          title: 'Sender X',
          artist: undefined,
          source: 'Apple Music',
          since: '2026-12-06T07:30:00Z',
          duration: undefined,
          position: undefined,
          positionAt: undefined,
        }),
      ]),
    )
    await renderWidget()
    const [tile] = tiles()
    expect(tile.querySelector('.mirror-music__live')).toHaveTextContent('LIVE')
    expect(tile.querySelector('.mirror-music__since')).toHaveTextContent('seit 08:30')
    expect(tile).toHaveTextContent('Radio · Apple Music')
    expect(tile.querySelector('.mirror-music__bar')).toBeNull()
    expect(tile.querySelector('.mirror-music__times')).toBeNull()
  })

  it('shows just "Radio" without a source and just "LIVE" without a start', async () => {
    setup(dashboard([track({ kind: 'live', artist: undefined, duration: undefined })]))
    await renderWidget()
    const [tile] = tiles()
    expect(tile.querySelector('.mirror-music__artist')).toHaveTextContent(/^Radio$/)
    expect(tile.querySelector('.mirror-music__live')).toHaveTextContent(/^LIVE$/)
  })

  it('leaves out the artist line of a track without artist, the rooms line without rooms, and names an empty title', async () => {
    setup(dashboard([track({ artist: undefined, rooms: [], title: '' })]))
    await renderWidget()
    const [tile] = tiles()
    expect(tile.querySelector('.mirror-music__artist')).toBeNull()
    expect(tile.querySelector('.mirror-music__rooms')).toBeNull()
    expect(tile.querySelector('h3')).toHaveTextContent('Unbekannter Titel')
  })

  it('shows neither bar nor times for a track without duration', async () => {
    setup(dashboard([track({ duration: undefined })]))
    await renderWidget()
    expect(tiles()[0].querySelector('.mirror-music__bar')).toBeNull()
    expect(tiles()[0].querySelector('.mirror-music__times')).toBeNull()
  })

  it('loads the cover from the mirror and falls back to the placeholder on error', async () => {
    setup(dashboard([track({ hasCover: true, coverId: 'abc 1' }), track({ title: 'Ohne' })]))
    await renderWidget()
    const [first, second] = tiles()
    const img = first.querySelector('img')!
    expect(img).toHaveAttribute('src', '/api/v1/dashboard/music/cover/abc%201')
    expect(img).toHaveAttribute('alt', '')
    expect(first.querySelector('.mirror-music__placeholder')).toBeNull()
    expect(second.querySelector('img')).toBeNull()
    expect(second.querySelector('.bi-music-note-beamed')).toBeInTheDocument()
    fireEvent.error(img)
    expect(first.querySelector('img')).toBeNull()
    expect(first.querySelector('.bi-music-note-beamed')).toBeInTheDocument()
  })

  it('renders nothing for an empty list', async () => {
    setup(dashboard([]))
    await renderWidget()
    expect(document.querySelector('[data-testid="host"]')).toBeEmptyDOMElement()
  })

  it('shows the heading and the message in place when the answer carries an error', async () => {
    setup(dashboard([], { error: 'Home Assistant ist nicht erreichbar.' }))
    await renderWidget()
    expect(root().querySelector('h2')).toHaveTextContent('Musik')
    expect(root().querySelector('.mirror-error')).toHaveTextContent('Home Assistant ist nicht erreichbar.')
    expect(tiles()).toHaveLength(0)
    expect(root().style.height).toBe('')
  })

  it('shows a message when the request fails', async () => {
    mockApi({ 'GET /api/v1/dashboard/music': () => problem(500, 'Kaputt') })
    await renderWidget()
    expect(root().querySelector('h2')).toHaveTextContent('Musik')
    expect(root().querySelector('.mirror-error')).toHaveTextContent('Die Musikdaten konnten nicht geladen werden.')
  })

  it.each([
    [756, 720, 720, 1],
    [1440, 720, 720, 1],
    [560, 720, 560, 560 / 720],
    [756, 600, 600, 600 / 720],
  ])('is as high as the region is wide with several playbacks, at most maxHeight (width %i, max %i)', async (width, maxHeight, height, scale) => {
    setup(dashboard([track(), track({ title: 'Lied B' })], { maxHeight }))
    await renderWidget(width)
    expect(root().style.height).toBe(`${height}px`)
    expect(Number(root().style.getPropertyValue('--s'))).toBeCloseTo(scale)
    const area = document.querySelector<HTMLElement>('.mirror-music__tiles')!
    expect(parseFloat(area.style.height)).toBeCloseTo(height - 57 * scale)
  })

  it.each([
    [756, 720, 1],
    [560, 720, 560 / 720],
    [756, 500, 500 / 720],
  ])('lies across with one playback: 57 + 340 high, scaled (width %i, max %i)', async (width, maxHeight, scale) => {
    setup(dashboard([track()], { maxHeight }))
    await renderWidget(width)
    expect(parseFloat(root().style.height)).toBeCloseTo((57 + 340) * scale)
    expect(Number(root().style.getPropertyValue('--s'))).toBeCloseTo(scale)
    const area = document.querySelector<HTMLElement>('.mirror-music__tiles')!
    expect(parseFloat(area.style.height)).toBeCloseTo(340 * scale)
    expect(tiles()[0].style.width).toBe(`${width}px`)
    expect(parseFloat(tiles()[0].style.height)).toBeCloseTo(340 * scale)
  })

  it('shows exactly 397 px for one playback in a 756 px region', async () => {
    setup(dashboard([track()]))
    await renderWidget(756)
    expect(root().style.height).toBe('397px')
  })

  it('puts the cover beside a column of rooms, title, artist and time bar in the large tile', async () => {
    setup(dashboard([track()]))
    await renderWidget()
    const tile = tiles()[0]
    const [cover, column] = [...tile.children]
    expect(cover).toHaveClass('mirror-music__cover')
    expect(column).toHaveClass('mirror-music__column')
    expect(column.querySelector('.mirror-music__cover')).toBeNull()
    expect([...column.children].map((c) => c.className)).toEqual([
      'mirror-music__rooms',
      'mirror-music__title',
      'mirror-music__artist',
      'mirror-music__progress',
    ])
  })

  it('ends the column of a radio tile with the LIVE line', async () => {
    setup(dashboard([track({ kind: 'live', artist: undefined, source: 'SWR3', duration: undefined, since: NOW })]))
    await renderWidget()
    const column = tiles()[0].querySelector('.mirror-music__column')!
    expect([...column.children].map((c) => c.className)).toEqual([
      'mirror-music__rooms',
      'mirror-music__title',
      'mirror-music__artist',
      'mirror-music__live',
    ])
  })

  it('falls back to 720 until the region is measured', async () => {
    setup(dashboard([track()], { maxHeight: 2560 }))
    await renderWidget(null)
    expect(root().style.height).toBe('397px')
    expect(tiles()[0].style.width).toBe('720px')
  })

  it('reloads at the pace of the server', async () => {
    const api = setup(dashboard([track()], { refreshSeconds: 10 }))
    await renderWidget()
    expect(api.callsTo('GET /api/v1/dashboard/music')).toHaveLength(1)
    await act(() => vi.advanceTimersByTimeAsync(9_000))
    expect(api.callsTo('GET /api/v1/dashboard/music')).toHaveLength(1)
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(api.callsTo('GET /api/v1/dashboard/music')).toHaveLength(2)
  })
  it('clears exactly the one-second interval it started when the widget goes', async () => {
    setup(dashboard([track()]))
    const clock = watchClock()
    const view = await renderWidget()
    expect(clock.started).toHaveLength(1)
    view.unmount()
    expect(clock.cleared.mock.calls.map(([id]) => id)).toContain(clock.started[0])
    clock.restore()
  })

  it('starts no clock for a paused track that has a duration', async () => {
    setup(dashboard([track({ state: 'paused' })]))
    const clock = watchClock()
    await renderWidget()
    expect(clock.started).toHaveLength(0)
    clock.restore()
  })

  it('starts no clock for a track without duration', async () => {
    setup(dashboard([track({ duration: undefined })]))
    const clock = watchClock()
    await renderWidget()
    expect(clock.started).toHaveLength(0)
    clock.restore()
  })

  it('shows the right time at once when a paused track starts playing, without waiting for the next second', async () => {
    let current = dashboard([track({ state: 'paused' })], { refreshSeconds: 10 })
    mockApi({ 'GET /api/v1/dashboard/music': () => json(current) })
    await renderWidget()
    expect(times(tiles()[0])[0]).toBe('1:00')
    current = dashboard([track({ position: 60, positionAt: '2026-12-06T09:00:10Z' })], { refreshSeconds: 10 })
    // Reload at 10 s plus a little; the first one-second tick of the new clock is still far away.
    await act(() => vi.advanceTimersByTimeAsync(10_300))
    expect(times(tiles()[0])[0]).toBe('1:00')
  })

  it('scales the gap with the size (region 600, max 720)', async () => {
    setup(dashboard([track(), track({ title: 'Lied B' })]))
    await renderWidget(600)
    const scale = 600 / 720
    const gap = 32 * scale
    expect(parseFloat(tiles()[1].style.left)).toBeCloseTo((600 - gap) / 2 + gap, 3)
    expect(parseFloat(tiles()[0].style.width)).toBeCloseTo((600 - gap) / 2, 3)
  })

  it('shows the placeholder when hasCover is false even though a coverId is set', async () => {
    setup(dashboard([track({ hasCover: false, coverId: 'abc' })]))
    await renderWidget()
    expect(tiles()[0].querySelector('img')).toBeNull()
    expect(tiles()[0].querySelector('.bi-music-note-beamed')).toBeInTheDocument()
  })

  it('belongs to the dashboard queries, so a dashboard-wide invalidation reloads it', async () => {
    expect(dashboardMusicQueryKey[0]).toBe('dashboard')
    const api = setup(dashboard([track()]))
    const view = await renderWidget()
    expect(api.callsTo('GET /api/v1/dashboard/music')).toHaveLength(1)
    await act(async () => {
      await view.client.invalidateQueries({ queryKey: ['dashboard'] })
    })
    await settle()
    expect(api.callsTo('GET /api/v1/dashboard/music')).toHaveLength(2)
  })
})
