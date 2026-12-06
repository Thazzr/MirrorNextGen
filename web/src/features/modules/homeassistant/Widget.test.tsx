import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { json, mockApi, problem } from '../../../test/mockApi.ts'
import { layoutOf } from '../../../test/dashboardFixtures.ts'
import { renderWithProviders } from '../../../test/renderWithProviders.tsx'
import { hintIcon } from './icons.ts'

const NBSP = ' '
const base = { configured: true, updatedAt: '2026-12-06T09:00:00+00:00', hints: [], rooms: [] }
/** A room as the server delivers it: the four flags are always there. */
const flags = { heating: false, boost: false, window: false, fault: false }

function setup(data: unknown | Response, layout = layoutOf({ bottomLeft: ['homeassistant'] })) {
  return mockApi({
    'GET /api/v1/kiosk/state': () => json({ rotation: 0, output: '', testPattern: false }),
    'GET /api/v1/dashboard/layout': () => json(layout),
    'GET /api/v1/dashboard/homeassistant': () => (data instanceof Response ? data.clone() : json(data)),
    'GET /api/v1/dashboard/bring': () => json({ configured: true, stale: false, items: [{ name: 'Milch', iconUrl: '' }] }),
  })
}

async function settled(api: ReturnType<typeof setup>) {
  await vi.waitFor(() => expect(api.callsTo('GET /api/v1/dashboard/homeassistant')).toHaveLength(1))
  await new Promise((r) => setTimeout(r, 20))
}

/** The row whose name element reads exactly `name`. */
const rowOf = async (name: string) => (await screen.findByText(name)).closest('li') as HTMLElement
const valueOf = (row: HTMLElement) => row.querySelector('.mirror-home__value') as HTMLElement

const home = () => document.querySelector('.mirror-home')

describe('home assistant widget', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-06T09:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows each hint as a row with its type symbol', async () => {
    setup({ ...base, hints: [{ type: 'rauch', level: 3, text: 'Rauchmelder im Flur' }, { type: 'fenster', level: 1, text: 'Fenster offen' }] })
    renderWithProviders('/')
    const first = (await screen.findByText('Rauchmelder im Flur')).closest('li') as HTMLElement
    expect(first.querySelector('i')).toHaveClass('bi-fire')
    expect(first.querySelector('i')).toHaveAttribute('aria-hidden', 'true')
    expect((screen.getByText('Fenster offen').closest('li') as HTMLElement).querySelector('i')).toHaveClass('bi-window')
    expect(screen.getByRole('complementary', { name: 'Zuhause' })).toBeInTheDocument()
  })

  it.each([
    [3, 'mirror-home__row--level3'],
    [2, 'mirror-home__row--level2'],
    [1, 'mirror-home__row--level1'],
  ])('gives a level %i hint the class %s', async (level, cls) => {
    setup({ ...base, hints: [{ type: 'frost', level, text: 'Hinweis' }] })
    renderWithProviders('/')
    expect((await screen.findByText('Hinweis')).closest('li')).toHaveClass(cls)
  })

  it('takes the symbol from the table and falls back to the neutral one', async () => {
    const table: [string, string][] = [
      ['rauch', 'fire'], ['fenster', 'window'], ['tuer', 'door-open'], ['heizung', 'thermometer-half'], ['internet', 'wifi-off'],
      ['frost', 'snow'], ['toner', 'printer'], ['batterie', 'battery'], ['backup', 'hdd'], ['ignaz', 'robot'], ['boiler', 'fire'], ['neu', 'info-circle'], ['', 'info-circle'], ['constructor', 'info-circle'],
    ]
    for (const [type, icon] of table) expect(hintIcon(type)).toBe(icon)
    setup({ ...base, hints: [{ type: 'unbekannt', level: 1, text: 'Etwas' }, { type: '', level: 1, text: 'Leer' }] })
    renderWithProviders('/')
    await screen.findByText('Etwas')
    expect((screen.getByText('Etwas').closest('li') as HTMLElement).querySelector('i')).toHaveClass('bi-info-circle')
    expect((screen.getByText('Leer').closest('li') as HTMLElement).querySelector('i')).toHaveClass('bi-info-circle')
  })

  it.each([
    [{ state: 'running', endsAt: '2026-12-06T13:27:56+00:00' }, 'fertig um 14:27'],
    [{ state: 'running', endsAt: '2026-12-06T13:27:56+00:00', progress: 24 }, `fertig um 14:27 · 24${NBSP}%`],
    [{ state: 'running' }, 'läuft'],
    [{ state: 'running', progress: 24 }, `läuft · 24${NBSP}%`],
    [{ state: 'done' }, 'fertig'],
  ])('shows the dishwasher %j with the value "%s"', async (dishwasher, value) => {
    setup({ ...base, dishwasher })
    renderWithProviders('/')
    const row = await rowOf('Geschirrspüler')
    expect(valueOf(row).textContent).toBe(value)
    expect(row.querySelector('i')).toHaveClass('bi-water')
  })

  it.each([
    [{ state: 'on', temperature: 179.6 }, `180${NBSP}°C`],
    [{ state: 'on' }, 'an'],
    [{ state: 'hot' }, 'noch heiß'],
  ])('shows the oven %j with the value "%s"', async (oven, value) => {
    setup({ ...base, oven })
    renderWithProviders('/')
    const row = await rowOf('Backofen')
    expect(valueOf(row).textContent).toBe(value)
    expect(row.querySelector('i')).toHaveClass('bi-thermometer-high')
  })

  it('shows the doorbell time in the local zone', async () => {
    setup({ ...base, doorbellAt: '2026-12-06T09:33:10+00:00' })
    renderWithProviders('/')
    const row = await rowOf('Geklingelt')
    expect(within(row).getByText('um 10:33')).toBe(valueOf(row))
    expect(row.querySelector('i')).toHaveClass('bi-bell')
  })

  describe('hot water tank', () => {
    const block = () => document.querySelector('.mirror-home__hotwater') as HTMLElement
    const fill = () => block().querySelector('.mirror-home__hotwater-level') as SVGElement

    it('shows temperature, name and state, and no row', async () => {
      setup({ ...base, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }], hotWater: { ready: true, temperature: 46.4, level: 0.5 } })
      renderWithProviders('/')
      await screen.findByText('Hinweis')
      expect(within(block()).getByText('46°')).toBeInTheDocument()
      expect(within(block()).getByText('Warmwasser')).toBeInTheDocument()
      expect(within(block()).getByText('bereit')).toBeInTheDocument()
      expect(document.querySelector('.mirror-home__rows')?.textContent).not.toContain('Warmwasser')
      expect(block().querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
      expect(fill()).not.toHaveClass('mirror-home__hotwater-level--warn')
    })

    it('marks a tank that is not ready with the accent', async () => {
      setup({ ...base, hotWater: { ready: false, temperature: 38, level: 0.3 } })
      renderWithProviders('/')
      await screen.findByText('nicht bereit')
      expect(screen.getByText('nicht bereit')).toHaveClass('mirror-home__hotwater-state--warn')
      expect(fill()).toHaveClass('mirror-home__hotwater-level--warn')
    })

    it.each([
      [0.5, '28', '32'],
      [0, '0', '60'],
      [1, '56', '4'],
      [undefined, '0', '60'],
      [1.5, '56', '4'],
      [-0.2, '0', '60'],
    ])('fills the tank for level %s with height %s', async (level, height, y) => {
      setup({ ...base, hotWater: { ready: true, temperature: 40, ...(level === undefined ? {} : { level }) } })
      renderWithProviders('/')
      await screen.findByText('Warmwasser')
      expect(fill()).toHaveAttribute('height', height)
      expect(fill()).toHaveAttribute('y', y)
      const clip = fill().getAttribute('clip-path') as string
      const id = /url\(#(.+)\)/.exec(clip)?.[1] as string
      expect(document.getElementById(id)).not.toBeNull()
    })

    it('shows the block without temperature never', async () => {
      const api = setup({ ...base, hotWater: { ready: true }, hints: [{ type: 'frost', level: 1, text: 'Sichtbar' }] })
      renderWithProviders('/')
      await screen.findByText('Sichtbar')
      await settled(api)
      expect(block()).toBeNull()
      expect(screen.queryByText('Warmwasser')).not.toBeInTheDocument()
    })

    it('stands after the rooms, or after the rows without rooms', async () => {
      setup({ ...base, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }], hotWater: { ready: true, temperature: 50, level: 0.5 }, rooms: [{ name: 'Bad', current: 22 }] })
      renderWithProviders('/')
      await screen.findByText('Hinweis')
      expect(document.querySelector('.mirror-home__rooms')?.nextElementSibling).toBe(block())
    })

    it('stands after the rows when there are no rooms', async () => {
      setup({ ...base, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }], hotWater: { ready: true, temperature: 50 } })
      renderWithProviders('/')
      await screen.findByText('Hinweis')
      expect(document.querySelector('.mirror-home__rows')?.nextElementSibling).toBe(block())
    })

    it('is the only content when nothing else is there', async () => {
      setup({ ...base, hotWater: { ready: true, temperature: 50 } })
      renderWithProviders('/')
      expect(await screen.findByText('50°')).toBeInTheDocument()
    })
  })

  it('gives a hint no value and lets its text span the columns', async () => {
    setup({ ...base, hints: [{ type: 'toner', level: 1, text: 'Toner Schwarz 0 %' }] })
    renderWithProviders('/')
    const text = await screen.findByText('Toner Schwarz 0 %')
    expect(text).toHaveClass('mirror-home__text--wide')
    const row = text.closest('li') as HTMLElement
    expect(row.querySelector('.mirror-home__value')).toBeNull()
    expect(row.querySelector('.mirror-home__name')).toBeNull()
  })

  it('shows the heading with data', async () => {
    setup({ ...base, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }] })
    renderWithProviders('/')
    await screen.findByText('Hinweis')
    const heading = screen.getByRole('heading', { level: 2, name: 'Zuhause' })
    expect(heading).toHaveClass('mirror-home__title')
    expect(home()?.firstElementChild).toBe(heading)
  })

  it('hides hot water without a temperature, and the kitchen without data', async () => {
    const api = setup({ ...base, hotWater: { ready: true }, hints: [{ type: 'frost', level: 1, text: 'Sichtbar' }] })
    renderWithProviders('/')
    await screen.findByText('Sichtbar')
    await settled(api)
    expect(screen.queryByText('Warmwasser')).not.toBeInTheDocument()
    expect(screen.queryByText(/Geschirrspüler|Backofen|Geklingelt/)).not.toBeInTheDocument()
  })

  it('keeps the order hints, kitchen, doorbell, then the rooms, then hot water', async () => {
    setup({
      ...base,
      hints: [{ type: 'frost', level: 1, text: 'Hinweis' }],
      dishwasher: { state: 'done' },
      oven: { state: 'hot' },
      doorbellAt: '2026-12-06T09:33:10+00:00',
      hotWater: { ready: true, temperature: 50 },
      rooms: [{ name: 'Bad', current: 22 }],
    })
    renderWithProviders('/')
    await screen.findByText('Hinweis')
    const rows = [...document.querySelectorAll('.mirror-home__row')].map((row) =>
      [...row.querySelectorAll('.mirror-home__text, .mirror-home__name, .mirror-home__value')].map((e) => e.textContent),
    )
    expect(rows).toEqual([
      ['Hinweis'],
      ['Geschirrspüler', 'fertig'],
      ['Backofen', 'noch heiß'],
      ['Geklingelt', 'um 10:33'],
    ])
    const list = document.querySelector('.mirror-home__rows') as HTMLElement
    expect(list.nextElementSibling).toHaveClass('mirror-home__rooms')
    expect(document.querySelector('.mirror-home__rooms')?.nextElementSibling).toHaveClass('mirror-home__hotwater')
  })

  it('shows rooms with a comma temperature, a dash and status symbols', async () => {
    // Rooms of an older sensor: the server translates its single status into the flags.
    setup({
      ...base,
      rooms: [
        { name: 'Wohnzimmer', current: 21.24, ...flags },
        { name: 'Bad', ...flags },
        { name: 'Küche', current: 20, status: 'window', ...flags, window: true },
        { name: 'Büro', current: 22.5, status: 'boost', ...flags, boost: true },
        { name: 'Flur', current: 19, status: 'fault', ...flags, fault: true },
      ],
    })
    renderWithProviders('/')
    await screen.findByText('Wohnzimmer')
    const room = (name: string) => screen.getByText(name).closest('li') as HTMLElement
    expect(within(room('Wohnzimmer')).getByText('21,2°').tagName).toBe('STRONG')
    expect(room('Wohnzimmer').querySelector('i')).toBeNull()
    expect(within(room('Bad')).getByText('–').tagName).toBe('STRONG')
    expect(within(room('Küche')).getByText('20,0°')).toBeInTheDocument()
    expect(room('Küche').querySelector('i')).toHaveClass('bi-window')
    expect(room('Küche').querySelector('i')).toHaveAttribute('aria-label', 'Fenster offen')
    expect(room('Büro').querySelector('i')).toHaveClass('bi-chevron-double-up')
    expect(room('Büro').querySelector('i')).toHaveAttribute('title', 'Boost')
    expect(room('Flur').querySelector('i')).toHaveClass('bi-exclamation-triangle', 'mirror-home__room-status--alert')
    expect(room('Flur').querySelector('i')).toHaveAttribute('aria-label', 'Störung')
    expect(room('Küche').querySelector('i')).not.toHaveClass('mirror-home__room-status--alert')
  })

  it('shows what the heating does: icon, note below, dimmed temperatures when off', async () => {
    setup({
      ...base,
      rooms: [
        { name: 'Wohnzimmer', current: 21, target: 22, ...flags, heating: true, mode: 'auto' },
        { name: 'Bad', current: 20, target: 22, ...flags, mode: 'manual', overrideUntil: '2026-12-06T20:30:00+01:00' },
        { name: 'Kinderzimmer', current: 18, target: 5, ...flags, mode: 'off' },
        { name: 'Büro', current: 22, target: 22, ...flags },
      ],
    })
    renderWithProviders('/')
    await screen.findByText('Wohnzimmer')
    const room = (name: string) => screen.getByText(name).closest('li') as HTMLElement
    expect(room('Wohnzimmer').querySelector('i')).toHaveClass('bi-fire')
    expect(room('Wohnzimmer').querySelector('i')).toHaveAttribute('aria-label', 'Heizt')
    expect(room('Wohnzimmer').querySelector('.mirror-home__room-note')).toBeNull()
    expect(room('Bad').querySelector('i')).toHaveClass('bi-hand-index')
    expect(room('Bad').querySelector('i')).toHaveAttribute('aria-label', 'Handbetrieb bis 20:30')
    const note = room('Bad').querySelector('.mirror-home__room-note') as HTMLElement
    expect(note).toHaveTextContent('bis 20:30')
    expect(note.parentElement).toBe(room('Bad'))
    expect(room('Kinderzimmer').querySelector('i')).toBeNull()
    expect(room('Kinderzimmer').querySelector('.mirror-home__room-note')).toHaveTextContent('aus')
    expect(room('Kinderzimmer').querySelector('.mirror-home__room-temperature')).toHaveClass('mirror-home__room-temperature--dim')
    expect(room('Bad').querySelector('.mirror-home__room-temperature')).not.toHaveClass('mirror-home__room-temperature--dim')
    expect(room('Büro').querySelector('i')).toBeNull()
    expect(room('Büro').querySelector('.mirror-home__room-note')).toBeNull()
  })

  it.each([
    ['away', true],
    ['home', false],
    ['guest', false],
    ['off', false],
    [undefined, false],
  ])('shows the setback line only for presence %s', async (presence, shown) => {
    setup({
      ...base,
      rooms: [{ name: 'Wohnzimmer', current: 21, ...flags }],
      ...(presence ? { heating: { presence } } : {}),
    })
    renderWithProviders('/')
    await screen.findByText('Wohnzimmer')
    const line = screen.queryByText('Abgesenkt – niemand zuhause')
    if (shown) {
      expect(line).toBeInTheDocument()
      expect(line?.nextElementSibling).toHaveClass('mirror-home__rooms')
    } else {
      expect(line).toBeNull()
    }
  })

  it('shows no setback line without rooms', async () => {
    setup({ ...base, heating: { presence: 'away' }, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }] })
    renderWithProviders('/')
    await screen.findByText('Hinweis')
    expect(screen.queryByText('Abgesenkt – niemand zuhause')).toBeNull()
  })

  it('shows the target next to the current temperature, whole numbers without decimals', async () => {
    setup({
      ...base,
      rooms: [
        { name: 'Wohnzimmer', current: 23, target: 23 },
        { name: 'Bad', current: 21.1, target: 18.5 },
        { name: 'Flur', current: 20 },
        { name: 'Büro', target: 19, status: 'boost', ...flags, boost: true },
      ],
    })
    renderWithProviders('/')
    await screen.findByText('Wohnzimmer')
    const room = (name: string) => screen.getByText(name).closest('li') as HTMLElement
    expect(within(room('Wohnzimmer')).getByText('23,0°')).toBeInTheDocument()
    expect(within(room('Wohnzimmer')).getByText('/ 23°').tagName).toBe('SMALL')
    expect(within(room('Bad')).getByText('/ 18,5°')).toBeInTheDocument()
    expect(room('Flur').querySelector('small')).toBeNull()
    expect(room('Flur')).not.toHaveTextContent('/')
    expect(within(room('Büro')).getByText('–')).toBeInTheDocument()
    expect(within(room('Büro')).getByText('/ 19°')).toBeInTheDocument()
    // The status symbol follows the target.
    const temperature = room('Büro').querySelector('.mirror-home__room-temperature') as HTMLElement
    expect(temperature.lastElementChild).toHaveClass('bi-chevron-double-up')
  })

  it.each([
    [6, '3'],
    [5, '3'],
    [4, '2'],
    [3, '3'],
    [2, '3'],
    [1, '3'],
  ])('lays %i rooms out in %s columns', async (count, columns) => {
    setup({ ...base, rooms: Array.from({ length: count }, (_, i) => ({ name: `Raum ${i + 1}`, current: 20 })) })
    renderWithProviders('/')
    await screen.findByText('Raum 1')
    const list = document.querySelector('.mirror-home__rooms') as HTMLElement
    expect(list).toHaveAttribute('data-columns', columns)
    expect(list.style.gridTemplateColumns).toBe(`repeat(${columns}, minmax(0px, 1fr))`) // jsdom serializes 0 as 0px
  })

  it('shows a real-world mix: six rooms, a toner notice, hot water', async () => {
    const temps: [number, number][] = [[23.0, 23], [21.1, 18], [21.6, 20], [21.9, 19], [20.8, 18], [22.1, 22]]
    setup({
      ...base,
      hints: [{ type: 'toner', level: 1, text: 'Toner Schwarz 0 %' }],
      hotWater: { ready: true, temperature: 46 },
      rooms: temps.map(([current, target], i) => ({ name: `Raum ${i + 1}`, current, target })),
    })
    renderWithProviders('/')
    await screen.findByText('Toner Schwarz 0 %')
    expect(document.querySelector('.mirror-home__rooms')).toHaveAttribute('data-columns', '3')
    expect(document.querySelectorAll('.mirror-home__room')).toHaveLength(6)
    const room2 = screen.getByText('Raum 2').closest('li') as HTMLElement
    expect(within(room2).getByText('21,1°')).toBeInTheDocument()
    expect(within(room2).getByText('/ 18°')).toBeInTheDocument()
    expect(within(document.querySelector('.mirror-home__hotwater') as HTMLElement).getByText('46°')).toBeInTheDocument()
  })

  it('rounds the dishwasher progress', async () => {
    setup({ ...base, dishwasher: { state: 'running', progress: 24.6 } })
    renderWithProviders('/')
    expect(valueOf(await rowOf('Geschirrspüler')).textContent).toBe(`läuft · 25${NBSP}%`)
  })

  it('orders current, target and status in the temperature line', async () => {
    setup({ ...base, rooms: [{ name: 'Büro', current: 22, target: 21, status: 'window', ...flags, window: true }] })
    renderWithProviders('/')
    await screen.findByText('Büro')
    const span = document.querySelector('.mirror-home__room-temperature') as HTMLElement
    expect(Array.from(span.children).map((c) => c.tagName)).toEqual(['STRONG', 'SMALL', 'I'])
  })

  it('renders no row list when there are only rooms', async () => {
    setup({ ...base, rooms: [{ name: 'Bad', current: 22 }] })
    renderWithProviders('/')
    await screen.findByText('Bad')
    expect(document.querySelector('.mirror-home__rows')).toBeNull()
  })

  it('renders no room list when there are only rows', async () => {
    setup({ ...base, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }] })
    renderWithProviders('/')
    await screen.findByText('Hinweis')
    expect(document.querySelector('.mirror-home__rooms')).toBeNull()
  })

  it('renders nothing when not configured', async () => {
    const api = setup({ ...base, configured: false, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }] })
    renderWithProviders('/')
    await settled(api)
    expect(home()).toBeNull()
  })

  it('renders nothing when everything is empty', async () => {
    const api = setup(base)
    renderWithProviders('/')
    await settled(api)
    expect(home()).toBeNull()
  })

  it('renders nothing without updatedAt and without error', async () => {
    const api = setup({ configured: true, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }], rooms: [] })
    renderWithProviders('/')
    await settled(api)
    expect(home()).toBeNull()
  })

  it('shows the error text of the body', async () => {
    setup({ configured: true, hints: [], rooms: [], error: 'Home Assistant ist nicht erreichbar.' })
    renderWithProviders('/')
    expect(await screen.findByText('Home Assistant ist nicht erreichbar.')).toHaveClass('mirror-error')
    expect(screen.getByRole('heading', { level: 2, name: 'Zuhause' })).toHaveClass('mirror-home__title')
  })

  it('shows an error text when the request fails', async () => {
    setup(problem(500, 'Kaputt'))
    renderWithProviders('/')
    expect(await screen.findByText('Die Daten von Home Assistant konnten nicht geladen werden.')).toHaveClass('mirror-error')
    expect(screen.getByRole('heading', { level: 2, name: 'Zuhause' })).toHaveClass('mirror-home__title')
  })

  it('leaves another widget in the region visible when home assistant fails', async () => {
    setup(problem(500, 'Kaputt'), layoutOf({ bottomLeft: ['homeassistant', 'bring'] }))
    renderWithProviders('/')
    await screen.findByText('Die Daten von Home Assistant konnten nicht geladen werden.')
    await waitFor(() => expect(screen.getByText('Milch')).toBeInTheDocument())
  })
})
