import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { json, mockApi, problem } from '../../../test/mockApi.ts'
import { layoutOf } from '../../../test/dashboardFixtures.ts'
import { renderWithProviders } from '../../../test/renderWithProviders.tsx'
import { hintIcon } from './icons.ts'

const NBSP = ' '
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

/** The device card whose name reads exactly `name`. */
const cardOf = async (name: string) => (await screen.findByText(name)).closest('li') as HTMLElement
const valueOf = (card: HTMLElement) => card.querySelector('.mirror-home__device-value') as HTMLElement
const arcOf = (card: HTMLElement) => card.querySelector('.mirror-home__ring-arc')
const roomOf = (name: string) => screen.getByText(name).closest('li') as HTMLElement
const noteOf = (room: HTMLElement) => room.querySelector('.mirror-home__room-note')
const temperatureOf = (room: HTMLElement) => room.querySelector('.mirror-home__room-temperature') as HTMLElement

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

  it('shows each hint as a pill with its type symbol', async () => {
    setup({ ...base, hints: [{ type: 'rauch', level: 3, text: 'Rauchmelder im Flur' }, { type: 'fenster', level: 1, text: 'Fenster offen' }] })
    renderWithProviders('/')
    const first = (await screen.findByText('Rauchmelder im Flur')).closest('li') as HTMLElement
    expect(first.querySelector('i')).toHaveClass('bi-fire')
    expect(first.querySelector('i')).toHaveAttribute('aria-hidden', 'true')
    expect((screen.getByText('Fenster offen').closest('li') as HTMLElement).querySelector('i')).toHaveClass('bi-window')
    expect(screen.getByRole('complementary', { name: 'Zuhause' })).toBeInTheDocument()
    expect(first.parentElement).toHaveClass('mirror-home__hints')
  })

  it('keeps the hints in the delivered order', async () => {
    setup({ ...base, hints: [{ type: 'frost', level: 1, text: 'Eins' }, { type: 'frost', level: 3, text: 'Zwei' }, { type: 'frost', level: 2, text: 'Drei' }] })
    renderWithProviders('/')
    await screen.findByText('Eins')
    expect([...document.querySelectorAll('.mirror-home__hint')].map((e) => e.textContent)).toEqual(['Eins', 'Zwei', 'Drei'])
  })

  it.each([
    [3, 'mirror-home__hint--level3'],
    [2, 'mirror-home__hint--level2'],
    [1, 'mirror-home__hint--level1'],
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

  describe('device cards', () => {
    it.each([
      [{ state: 'running', endsAt: '2026-12-06T13:27:56+00:00' }, 'fertig 14:27', 'fertig'],
      [{ state: 'running', endsAt: '2026-12-06T13:27:56+00:00', progress: 24 }, 'fertig 14:27', 'fertig'],
      [{ state: 'running' }, 'läuft', undefined],
      [{ state: 'running', progress: 24 }, 'läuft', undefined],
      [{ state: 'done' }, 'fertig', undefined],
    ])('shows the dishwasher %j with the value "%s"', async (dishwasher, value, small) => {
      setup({ ...base, dishwasher })
      renderWithProviders('/')
      const card = await cardOf('Geschirrspüler')
      expect(valueOf(card).textContent).toBe(value)
      expect(valueOf(card).querySelector('small')?.textContent).toBe(small)
      expect(card.querySelector('.mirror-home__ring i')).toHaveClass('bi-water')
    })

    it.each([
      [{ state: 'running', progress: 24 }, '0.24'],
      [{ state: 'running', endsAt: '2026-12-06T13:27:56+00:00', progress: 50.5 }, '0.505'],
      [{ state: 'running', progress: 150 }, '1'],
      [{ state: 'done' }, '1'],
    ])('draws the dishwasher ring for %j with share %s', async (dishwasher, share) => {
      setup({ ...base, dishwasher })
      renderWithProviders('/')
      const arc = arcOf(await cardOf('Geschirrspüler')) as SVGElement
      expect(arc).toHaveAttribute('data-share', share)
      const length = 2 * Math.PI * 30
      expect(Number(arc.getAttribute('stroke-dasharray')?.split(' ')[0])).toBeCloseTo(length * Number(share), 4)
    })

    it('draws no arc for a running dishwasher without progress', async () => {
      setup({ ...base, dishwasher: { state: 'running' } })
      renderWithProviders('/')
      const card = await cardOf('Geschirrspüler')
      expect(arcOf(card)).toBeNull()
      expect(card.querySelector('.mirror-home__ring-track')).not.toBeNull()
    })

    it.each([
      [{ state: 'on', temperature: 179.6 }, `180${NBSP}°C`],
      [{ state: 'on' }, 'an'],
      [{ state: 'hot' }, 'noch heiß'],
    ])('shows the oven %j with the value "%s" and a bare ring', async (oven, value) => {
      setup({ ...base, oven })
      renderWithProviders('/')
      const card = await cardOf('Backofen')
      expect(valueOf(card).textContent).toBe(value)
      expect(card.querySelector('.mirror-home__ring i')).toHaveClass('bi-thermometer-high')
      expect(arcOf(card)).toBeNull()
    })

    it('shows the doorbell time in the local zone', async () => {
      setup({ ...base, doorbellAt: '2026-12-06T09:33:10+00:00' })
      renderWithProviders('/')
      const card = await cardOf('Geklingelt')
      expect(valueOf(card).textContent).toBe('um 10:33')
      expect(valueOf(card).querySelector('small')?.textContent).toBe('um')
      expect(card.querySelector('.mirror-home__ring i')).toHaveClass('bi-bell')
      expect(arcOf(card)).toBeNull()
    })

    it('shows ready hot water with its level and a grey note', async () => {
      setup({ ...base, hotWater: { ready: true, temperature: 46.6, level: 0.5 } })
      renderWithProviders('/')
      const card = await cardOf('Warmwasser')
      expect(valueOf(card).textContent).toBe('47° bereit')
      expect(valueOf(card).querySelector('small')).not.toHaveClass('mirror-home__device-note--warn')
      expect(card.querySelector('.mirror-home__ring i')).toHaveClass('bi-droplet-half')
      const arc = arcOf(card) as SVGElement
      expect(arc).toHaveAttribute('data-share', '0.5')
      expect(arc).toHaveAttribute('stroke', '#ffa24c')
    })

    it('marks hot water that is not ready in blue', async () => {
      setup({ ...base, hotWater: { ready: false, temperature: 38, level: 0.3 } })
      renderWithProviders('/')
      const card = await cardOf('Warmwasser')
      expect(valueOf(card).textContent).toBe('38° nicht bereit')
      expect(screen.getByText('nicht bereit')).toHaveClass('mirror-home__device-note--warn')
      expect(arcOf(card)).toHaveAttribute('stroke', '#7fc8ff')
    })

    it('leaves the ring of hot water empty without a level', async () => {
      setup({ ...base, hotWater: { ready: true, temperature: 40 } })
      renderWithProviders('/')
      expect(arcOf(await cardOf('Warmwasser'))).toBeNull()
    })

    it('shows no hot water card without a temperature', async () => {
      const api = setup({ ...base, hotWater: { ready: true }, hints: [{ type: 'frost', level: 1, text: 'Sichtbar' }] })
      renderWithProviders('/')
      await screen.findByText('Sichtbar')
      await settled(api)
      expect(screen.queryByText('Warmwasser')).not.toBeInTheDocument()
      expect(document.querySelector('.mirror-home__devices')).toBeNull()
    })

    it('shows no card for a kitchen without data', async () => {
      const api = setup({ ...base, hints: [{ type: 'frost', level: 1, text: 'Sichtbar' }] })
      renderWithProviders('/')
      await screen.findByText('Sichtbar')
      await settled(api)
      expect(screen.queryByText(/Geschirrspüler|Backofen|Geklingelt/)).not.toBeInTheDocument()
    })

    it('keeps the order dishwasher, oven, doorbell, hot water', async () => {
      setup({
        ...base,
        hotWater: { ready: true, temperature: 50 },
        doorbellAt: '2026-12-06T09:33:10+00:00',
        oven: { state: 'hot' },
        dishwasher: { state: 'done' },
      })
      renderWithProviders('/')
      await screen.findByText('Warmwasser')
      expect([...document.querySelectorAll('.mirror-home__device-name')].map((e) => e.textContent)).toEqual(['Geschirrspüler', 'Backofen', 'Geklingelt', 'Warmwasser'])
    })

    it.each([[1], [2], [3], [4]])('spans both columns with the last card only for an odd count (%i cards)', async (count) => {
      const all = {
        dishwasher: { state: 'done' },
        oven: { state: 'hot' },
        doorbellAt: '2026-12-06T09:33:10+00:00',
        hotWater: { ready: true, temperature: 50 },
      }
      const keys = ['dishwasher', 'oven', 'doorbellAt', 'hotWater'] as const
      const data = Object.fromEntries(keys.slice(0, count).map((k) => [k, all[k]]))
      setup({ ...base, ...data })
      renderWithProviders('/')
      await vi.waitFor(() => expect(document.querySelectorAll('.mirror-home__device')).toHaveLength(count))
      const wide = [...document.querySelectorAll('.mirror-home__device')].map((e) => e.classList.contains('mirror-home__device--wide'))
      expect(wide).toEqual(Array.from({ length: count }, (_, i) => count % 2 === 1 && i === count - 1))
    })
  })

  it('shows the heading with data', async () => {
    setup({ ...base, hints: [{ type: 'frost', level: 1, text: 'Hinweis' }] })
    renderWithProviders('/')
    await screen.findByText('Hinweis')
    const heading = screen.getByRole('heading', { level: 2, name: 'Zuhause' })
    expect(heading).toHaveClass('mirror-home__title')
    expect(home()?.firstElementChild).toBe(heading)
  })

  it('keeps the order hints, devices, setback line, then the room tiles', async () => {
    setup({
      ...base,
      hints: [{ type: 'frost', level: 1, text: 'Hinweis' }],
      dishwasher: { state: 'done' },
      heating: { presence: 'away' },
      hotWater: { ready: true, temperature: 50 },
      rooms: [{ name: 'Bad', current: 22 }],
    })
    renderWithProviders('/')
    await screen.findByText('Hinweis')
    const parts = [...(home() as HTMLElement).children].map((e) => e.className)
    expect(parts).toEqual(['mirror-home__title', 'mirror-home__hints', 'mirror-home__devices', 'mirror-home__setback', 'mirror-home__rooms'])
  })

  describe('room tiles', () => {
    it('shows a comma temperature with one decimal, and a dash without value', async () => {
      setup({
        ...base,
        rooms: [
          { name: 'Wohnzimmer', current: 21.24, ...flags },
          { name: 'Bad', ...flags },
          { name: 'Flur', current: 20, ...flags },
        ],
      })
      renderWithProviders('/')
      await screen.findByText('Wohnzimmer')
      expect(temperatureOf(roomOf('Wohnzimmer')).textContent).toBe('21,2°')
      expect(temperatureOf(roomOf('Bad')).textContent).toBe('–')
      expect(temperatureOf(roomOf('Flur')).textContent).toBe('20,0°')
    })

    it('shows the target as a note, whole numbers without decimals', async () => {
      setup({
        ...base,
        rooms: [
          { name: 'Wohnzimmer', current: 23, target: 21, ...flags },
          { name: 'Bad', current: 21.1, target: 21.5, ...flags },
          { name: 'Flur', current: 20, ...flags },
        ],
      })
      renderWithProviders('/')
      await screen.findByText('Wohnzimmer')
      expect(noteOf(roomOf('Wohnzimmer'))).toHaveTextContent('Soll 21°')
      expect(noteOf(roomOf('Bad'))).toHaveTextContent('Soll 21,5°')
      expect(noteOf(roomOf('Flur'))).toBeNull()
      expect(roomOf('Wohnzimmer').querySelector('i')).toBeNull()
      expect(roomOf('Wohnzimmer').className).toBe('mirror-home__room')
    })

    it.each([
      ['fault', { fault: true }, 'exclamation-triangle-fill', 'Störung', 'Störung'],
      ['window', { window: true }, 'wind', 'Fenster offen', 'Fenster offen'],
      ['manual', { mode: 'manual', overrideUntil: '2026-12-06T20:30:00+01:00' }, 'hand-index', 'Handbetrieb bis 20:30', 'Hand bis 20:30'],
      ['manual', { mode: 'manual' }, 'hand-index', 'Handbetrieb', 'Handbetrieb'],
      ['boost', { boost: true }, 'chevron-double-up', 'Boost', 'Boost auf 22°'],
      ['heating', { heating: true }, 'fire', 'Heizt', 'heizt auf 22°'],
    ])('shows the status %s with symbol, note and kind classes (%#)', async (kind, patch, icon, label, note) => {
      setup({ ...base, rooms: [{ name: 'Büro', current: 21, target: 22, ...flags, ...patch }] })
      renderWithProviders('/')
      await screen.findByText('Büro')
      const room = roomOf('Büro')
      const symbol = room.querySelector('i') as HTMLElement
      expect(symbol).toHaveClass(`bi-${icon}`, `mirror-home__room-status--${kind}`)
      expect(symbol).toHaveAttribute('role', 'img')
      expect(symbol).toHaveAttribute('aria-label', label)
      expect(symbol).toHaveAttribute('title', label)
      expect(symbol.parentElement).toHaveClass('mirror-home__room-top')
      expect(noteOf(room)).toHaveTextContent(note)
      expect(noteOf(room)).toHaveClass(`mirror-home__room-note--${kind}`)
      expect(room).toHaveClass(`mirror-home__room--${kind}`)
      expect(temperatureOf(room)).not.toHaveClass('mirror-home__room-temperature--dim')
    })

    it('puts a window tint and a fault tint on their tiles', async () => {
      setup({
        ...base,
        rooms: [
          { name: 'Bad', current: 21, ...flags, fault: true },
          { name: 'Büro', current: 21, ...flags, window: true },
        ],
      })
      renderWithProviders('/')
      await screen.findByText('Bad')
      expect(roomOf('Bad')).toHaveClass('mirror-home__room--fault')
      expect(roomOf('Büro')).toHaveClass('mirror-home__room--window')
    })

    it('shows boost and heating without target as plain words', async () => {
      setup({
        ...base,
        rooms: [
          { name: 'Bad', current: 21, ...flags, boost: true },
          { name: 'Büro', current: 21, ...flags, heating: true },
        ],
      })
      renderWithProviders('/')
      await screen.findByText('Bad')
      expect(noteOf(roomOf('Bad'))).toHaveTextContent(/^Boost$/)
      expect(noteOf(roomOf('Büro'))).toHaveTextContent(/^heizt$/)
    })

    it('shows "aus" without a symbol and fades the temperature', async () => {
      setup({
        ...base,
        rooms: [
          { name: 'Gästezimmer', current: 18, target: 5, ...flags, mode: 'off' },
          { name: 'Büro', current: 22, target: 22, ...flags },
        ],
      })
      renderWithProviders('/')
      await screen.findByText('Gästezimmer')
      const room = roomOf('Gästezimmer')
      expect(room.querySelector('i')).toBeNull()
      expect(noteOf(room)).toHaveTextContent(/^aus$/)
      expect(temperatureOf(room)).toHaveClass('mirror-home__room-temperature--dim')
      expect(temperatureOf(roomOf('Büro'))).not.toHaveClass('mirror-home__room-temperature--dim')
    })

    it('goes by the first matching status', async () => {
      setup({
        ...base,
        rooms: [
          { name: 'A', current: 20, target: 22, ...flags, fault: true, window: true, heating: true },
          { name: 'B', current: 20, target: 22, ...flags, window: true, heating: true, mode: 'off' },
          { name: 'C', current: 20, target: 22, ...flags, mode: 'off', boost: true },
          { name: 'D', current: 20, target: 22, ...flags, mode: 'manual', boost: true, heating: true },
          { name: 'E', current: 20, target: 22, ...flags, boost: true, heating: true },
        ],
      })
      renderWithProviders('/')
      await screen.findByText('A')
      const icons = ['A', 'B', 'C', 'D', 'E'].map((n) => roomOf(n).querySelector('i')?.className.match(/bi-[a-z-]+/)?.[0])
      expect(icons).toEqual(['bi-exclamation-triangle-fill', 'bi-wind', undefined, 'bi-hand-index', 'bi-chevron-double-up'])
    })

    it('translates the single status of an older sensor', async () => {
      setup({ ...base, rooms: [{ name: 'Küche', current: 20, status: 'window', ...flags, window: true }] })
      renderWithProviders('/')
      await screen.findByText('Küche')
      expect(roomOf('Küche').querySelector('i')).toHaveClass('bi-wind')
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
      expect(line?.querySelector('i')).toHaveClass('bi-house-slash')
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

  it('renders only the blocks that have content', async () => {
    setup({ ...base, rooms: [{ name: 'Bad', current: 22 }] })
    renderWithProviders('/')
    await screen.findByText('Bad')
    expect(document.querySelector('.mirror-home__hints')).toBeNull()
    expect(document.querySelector('.mirror-home__devices')).toBeNull()
  })

  it('is only the device card when nothing else is there', async () => {
    setup({ ...base, hotWater: { ready: true, temperature: 50 } })
    renderWithProviders('/')
    expect(await screen.findByText('50°')).toBeInTheDocument()
    expect(document.querySelector('.mirror-home__rooms')).toBeNull()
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
    const room2 = roomOf('Raum 2')
    expect(within(room2).getByText('21,1°')).toBeInTheDocument()
    expect(within(room2).getByText('Soll 18°')).toBeInTheDocument()
    expect(within(document.querySelector('.mirror-home__devices') as HTMLElement).getByText('Warmwasser')).toBeInTheDocument()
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
