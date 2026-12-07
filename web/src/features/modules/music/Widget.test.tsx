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
    expect(times(tile)).toEqual(['1:00', '\u22123:48'])
    expect((tile.querySelector('.mirror-music__fill') as HTMLElement).style.width).toBe('20.8333%')
  })

  it('shows two playbacks as tall tiles', async () => {
    setup(dashboard([track(), track({ title: 'Lied B', artist: 'Band B', rooms: ['Bad'], position: 120, positionAt: undefined })]))
    await renderWidget()
    expect(tiles().map((t) => t.dataset.form)).toEqual(['hoch', 'hoch'])
    expect(tiles()[1].querySelector('h3')).toHaveTextContent('Lied B')
    expect(tiles()[1]).toHaveTextContent('Band B')
    expect(tiles()[1].querySelector('.mirror-music__rooms')).toHaveTextContent('Bad')
    expect(times(tiles()[1])).toEqual(['2:00', '\u22122:48'])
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
    // Wide form: the meta line already names the source, so the artist line is only "Radio".
    expect(tile.querySelector('.mirror-music__artist')).toHaveTextContent(/^Radio$/)
    expect(tile.querySelector('.mirror-music__meta')).toHaveTextContent('Apple Music')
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
    [1440, 720, 720, 1],
    [756, 600, 600, 600 / 720],
  ])('is as high as the region is wide with three playbacks, at most maxHeight (width %i, max %i)', async (width, maxHeight, height, scale) => {
    setup(dashboard([track(), track({ title: 'Lied B' }), track({ title: 'Lied C' })], { maxHeight }))
    await renderWidget(width)
    expect(root().style.height).toBe(`${height}px`)
    expect(Number(root().style.getPropertyValue('--s'))).toBeCloseTo(scale)
    const area = document.querySelector<HTMLElement>('.mirror-music__tiles')!
    expect(parseFloat(area.style.height)).toBeCloseTo(height - 57 * scale)
  })

  it.each([
    [756, 720, 646, 1],
    [560, 720, (57 + 261) * (560 / 720) + ((560 - 32 * (560 / 720)) / 2 - 34 * (560 / 720)), 560 / 720],
    // The square wins when the content would be higher than it.
    [1440, 720, 720, 1],
    [756, 600, 600, 600 / 720],
  ])('is only as high as the content needs with two playbacks, never above the square (width %i, max %i)', async (width, maxHeight, height, scale) => {
    setup(dashboard([track(), track({ title: 'Lied B' })], { maxHeight }))
    await renderWidget(width)
    expect(parseFloat(root().style.height)).toBeCloseTo(height)
    expect(Number(root().style.getPropertyValue('--s'))).toBeCloseTo(scale)
    const area = document.querySelector<HTMLElement>('.mirror-music__tiles')!
    expect(parseFloat(area.style.height)).toBeCloseTo(height - 57 * scale)
  })

  it.each([
    [756, 720, 1],
    [560, 720, 560 / 720],
    [756, 500, 500 / 720],
  ])('lies across with one playback: 57 + 328 high, scaled (width %i, max %i)', async (width, maxHeight, scale) => {
    setup(dashboard([track()], { maxHeight }))
    await renderWidget(width)
    expect(parseFloat(root().style.height)).toBeCloseTo((57 + 328) * scale)
    expect(Number(root().style.getPropertyValue('--s'))).toBeCloseTo(scale)
    const area = document.querySelector<HTMLElement>('.mirror-music__tiles')!
    expect(parseFloat(area.style.height)).toBeCloseTo(328 * scale)
    expect(tiles()[0].style.width).toBe(`${width}px`)
    expect(parseFloat(tiles()[0].style.height)).toBeCloseTo(328 * scale)
  })

  it('shows exactly 385 px for one playback in a 756 px region', async () => {
    setup(dashboard([track()]))
    await renderWidget(756)
    expect(root().style.height).toBe('385px')
  })

  it('puts the cover beside a column of meta line, title, artist and time bar in the large tile', async () => {
    setup(dashboard([track()]))
    await renderWidget()
    const tile = tiles()[0]
    const [cover, column] = [...tile.children]
    expect(cover).toHaveClass('mirror-music__cover')
    expect(column).toHaveClass('mirror-music__column')
    expect(column.querySelector('.mirror-music__cover')).toBeNull()
    expect([...column.children].map((c) => c.className)).toEqual([
      'mirror-music__meta',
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
      'mirror-music__meta',
      'mirror-music__title',
      'mirror-music__artist',
      'mirror-music__live',
    ])
  })

  it('falls back to 720 until the region is measured', async () => {
    setup(dashboard([track()], { maxHeight: 2560 }))
    await renderWidget(null)
    expect(root().style.height).toBe('385px')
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

  const backdrop = (tile: HTMLElement) => tile.querySelector<HTMLElement>('.mirror-music__backdrop')

  it('draws the blurred cover as the card background with the same URL, and a neutral card without cover', async () => {
    setup(dashboard([track({ hasCover: true, coverId: 'abc 1' }), track({ title: 'Ohne' })]))
    await renderWidget()
    const [first, second] = tiles()
    const url = '/api/v1/dashboard/music/cover/abc%201'
    expect(backdrop(first)!.style.backgroundImage).toContain(url)
    expect(first.querySelector('img')).toHaveAttribute('src', url)
    expect(first).not.toHaveClass('mirror-music__tile--plain')
    expect(backdrop(second)).toBeNull()
    expect(second).toHaveClass('mirror-music__tile--plain')
  })

  it('drops the background and turns neutral when the cover does not load', async () => {
    setup(dashboard([track({ hasCover: true, coverId: 'x' })]))
    await renderWidget()
    const [tile] = tiles()
    expect(backdrop(tile)).not.toBeNull()
    fireEvent.error(tile.querySelector('img')!)
    expect(backdrop(tile)).toBeNull()
    expect(tile).toHaveClass('mirror-music__tile--plain')
  })

  it('shows rooms joined by dots and, in the large tile, the source as text with its symbol', async () => {
    setup(dashboard([track({ source: 'Spotify' })]))
    await renderWidget()
    const meta = tiles()[0].querySelector('.mirror-music__meta')!
    expect(meta.querySelector('.mirror-music__rooms')).toHaveTextContent('Küche · Bad')
    expect(meta.querySelector('.mirror-music__source')).toHaveTextContent('Spotify')
    expect(meta.querySelector('.bi-spotify')).toBeInTheDocument()
  })

  it('shows only the source symbol in a tall tile and none for an unknown source', async () => {
    setup(dashboard([track({ source: 'Spotify' }), track({ source: 'Plattenspieler' })]))
    await renderWidget()
    const [a, b] = tiles()
    expect(a.querySelector('.mirror-music__meta .bi-spotify')).toBeInTheDocument()
    expect(a.querySelector('.mirror-music__meta')).not.toHaveTextContent('Spotify')
    expect(b.querySelector('.mirror-music__meta i[class*="bi-"]:not(.bi-pause-fill)')).toBeNull()
    expect(b.querySelector('.mirror-music__meta')).not.toHaveTextContent('Plattenspieler')
  })

  it('shows the source text for an unknown source in the large tile, without a symbol', async () => {
    setup(dashboard([track({ source: 'Plattenspieler' })]))
    await renderWidget()
    const source = tiles()[0].querySelector('.mirror-music__source')!
    expect(source).toHaveTextContent('Plattenspieler')
    expect(source.querySelector('i')).toBeNull()
  })

  it('shows moving bars while playing and a pause symbol, dimmed, when paused', async () => {
    setup(dashboard([track(), track({ state: 'paused' })]))
    await renderWidget()
    const [playing, paused] = tiles()
    expect(playing.querySelectorAll('.mirror-music__eq span')).toHaveLength(4)
    expect(playing.querySelector('.bi-pause-fill')).toBeNull()
    expect(paused.querySelector('.mirror-music__eq')).toBeNull()
    expect(paused.querySelector('.bi-pause-fill')).toBeInTheDocument()
    expect(paused).toHaveClass('mirror-music__tile--paused')
    expect(playing).not.toHaveClass('mirror-music__tile--paused')
  })

  it('shows the album in the large, tall and wide tiles, but not in small ones nor for radio', async () => {
    const withAlbum = (n: number) => Array.from({ length: n }, (_, i) => track({ title: `T${i}`, album: `Album ${i}` }))
    for (const [count, forms] of [
      [1, ['gross']],
      [2, ['hoch', 'hoch']],
      [3, ['breit', 'klein', 'klein']],
    ] as const) {
      setup(dashboard(withAlbum(count)))
      const view = await renderWidget()
      expect(tiles().map((t) => [t.dataset.form, t.querySelector('.mirror-music__album') !== null])).toEqual(
        forms.map((f) => [f, f !== 'klein']),
      )
      view.unmount()
    }
    setup(dashboard([track({ kind: 'live', album: 'Album', duration: undefined })]))
    await renderWidget()
    expect(tiles()[0].querySelector('.mirror-music__album')).toBeNull()
  })

  it('shows elapsed and remaining time with a real minus sign and no knob', async () => {
    setup(dashboard([track({ duration: 216, position: 14, positionAt: undefined })]))
    await renderWidget()
    expect(times(tiles()[0])).toEqual(['0:14', '\u22123:22'])
    expect(tiles()[0].querySelector('.mirror-music__knob')).toBeNull()
  })

  it('is (57 + 328) x s high with one playback and the content height with two (at most min(width, maxHeight))', async () => {
    setup(dashboard([track()], { maxHeight: 2560 }))
    const one = await renderWidget(756)
    expect(parseFloat(root().style.height)).toBeCloseTo((385 * 756) / 720)
    one.unmount()
    setup(dashboard([track(), track({ title: 'B' })], { maxHeight: 2560 }))
    await renderWidget(560)
    const s = 560 / 720
    expect(parseFloat(root().style.height)).toBeCloseTo((57 + 261) * s + ((560 - 32 * s) / 2 - 34 * s))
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

  it('names the source in the artist line of the narrow forms ("Radio · Quelle"), without source just "Radio"', async () => {
    const live = (title: string, source?: string) => track({ kind: 'live', title, artist: undefined, source, duration: undefined })
    setup(dashboard([live('A', 'Apple Music'), live('B')]))
    await renderWidget()
    const [a, b] = tiles()
    expect(a.dataset.form).toBe('hoch')
    expect(a.querySelector('.mirror-music__artist')).toHaveTextContent(/^Radio · Apple Music$/)
    expect(a.querySelector('.mirror-music__meta')).not.toHaveTextContent('Apple Music')
    expect(b.querySelector('.mirror-music__artist')).toHaveTextContent(/^Radio$/)
  })

  it('separates rooms and source with " · " only when rooms exist', async () => {
    setup(dashboard([track({ source: 'Spotify' })]))
    const first = await renderWidget()
    const meta = tiles()[0]
    expect(meta.querySelector('.mirror-music__source')!.textContent).toBe(' · Spotify')
    first.unmount()

    setup(dashboard([track({ source: 'Spotify', rooms: [] })]))
    await renderWidget()
    expect(tiles()[0].querySelector('.mirror-music__source')!.textContent).toBe('Spotify')
    expect(tiles()[0].querySelector('.mirror-music__rooms')).toBeNull()
  })

  it('shows the source text in the wide form, but only the symbol in the small forms', async () => {
    setup(dashboard([track({ source: 'Spotify' }), track({ source: 'Spotify' }), track({ source: 'Spotify' })]))
    await renderWidget()
    const [a, b, c] = tiles()
    expect(a.dataset.form).toBe('breit')
    expect(a.querySelector('.mirror-music__source')).toHaveTextContent('Spotify')
    for (const small of [b, c]) {
      expect(small.dataset.form).toBe('klein')
      expect(small.querySelector('.mirror-music__source')).toBeNull()
      expect(small.querySelector('.mirror-music__source-icon')).toBeInTheDocument()
    }
  })

  it('renders no source element without a source', async () => {
    setup(dashboard([track({ source: undefined })]))
    await renderWidget()
    expect(tiles()[0].dataset.form).toBe('gross')
    expect(tiles()[0].querySelector('.mirror-music__source')).toBeNull()
  })

  it('shows plain "Radio" in the artist line of the wide form and names the source in the meta line', async () => {
    const live = track({ kind: 'live', artist: undefined, source: 'SWR3', duration: undefined })
    setup(dashboard([live, track(), track()]))
    await renderWidget()
    const a = tiles()[0]
    expect(a.dataset.form).toBe('breit')
    expect(a.querySelector('.mirror-music__artist')!.textContent).toBe('Radio')
    expect(a.querySelector('.mirror-music__meta')).toHaveTextContent('SWR3')
  })
})
