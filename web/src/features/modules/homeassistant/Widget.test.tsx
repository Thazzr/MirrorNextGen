import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { json, mockApi, problem } from '../../../test/mockApi.ts'
import { layoutOf } from '../../../test/dashboardFixtures.ts'
import { renderWithProviders } from '../../../test/renderWithProviders.tsx'
import { hintIcon } from './icons.ts'

const NBSP = ' '
const base = { configured: true, updatedAt: '2026-12-06T09:00:00+00:00', hints: [], rooms: [] }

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

/** Matches the row text exactly; the default matcher would collapse the no-break spaces. */
const rowText = (text: string) =>
  screen.findByText((_, el) => el?.classList.contains('mirror-home__text') === true && el.textContent === text)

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
      ['frost', 'snow'], ['toner', 'printer'], ['batterie', 'battery'], ['backup', 'hdd'], ['neu', 'info-circle'], ['', 'info-circle'], ['constructor', 'info-circle'],
    ]
    for (const [type, icon] of table) expect(hintIcon(type)).toBe(icon)
    setup({ ...base, hints: [{ type: 'unbekannt', level: 1, text: 'Etwas' }, { type: '', level: 1, text: 'Leer' }] })
    renderWithProviders('/')
    await screen.findByText('Etwas')
    expect((screen.getByText('Etwas').closest('li') as HTMLElement).querySelector('i')).toHaveClass('bi-info-circle')
    expect((screen.getByText('Leer').closest('li') as HTMLElement).querySelector('i')).toHaveClass('bi-info-circle')
  })

  it.each([
    [{ state: 'running', endsAt: '2026-12-06T13:27:56+00:00' }, 'Geschirrspüler fertig um 14:27'],
    [{ state: 'running', endsAt: '2026-12-06T13:27:56+00:00', progress: 24 }, `Geschirrspüler fertig um 14:27 · 24${NBSP}%`],
    [{ state: 'running' }, 'Geschirrspüler läuft'],
    [{ state: 'running', progress: 24 }, `Geschirrspüler läuft · 24${NBSP}%`],
    [{ state: 'done' }, 'Geschirrspüler fertig'],
  ])('shows the dishwasher %j as "%s"', async (dishwasher, text) => {
    setup({ ...base, dishwasher })
    renderWithProviders('/')
    const row = (await rowText(text)).closest('li') as HTMLElement
    expect(row.querySelector('i')).toHaveClass('bi-water')
  })

  it.each([
    [{ state: 'on', temperature: 179.6 }, `Backofen 180${NBSP}°C`],
    [{ state: 'on' }, 'Backofen an'],
    [{ state: 'hot' }, 'Backofen noch heiß'],
  ])('shows the oven %j as "%s"', async (oven, text) => {
    setup({ ...base, oven })
    renderWithProviders('/')
    const row = (await rowText(text)).closest('li') as HTMLElement
    expect(row.querySelector('i')).toHaveClass('bi-thermometer-high')
  })

  it('shows the doorbell time in the local zone', async () => {
    setup({ ...base, doorbellAt: '2026-12-06T09:33:10+00:00' })
    renderWithProviders('/')
    const row = (await screen.findByText('Geklingelt um 10:33')).closest('li') as HTMLElement
    expect(row.querySelector('i')).toHaveClass('bi-bell')
  })

  it('shows hot water rounded, plain when ready', async () => {
    setup({ ...base, hotWater: { ready: true, temperature: 46.6 } })
    renderWithProviders('/')
    const row = (await rowText(`Warmwasser 47${NBSP}°C`)).closest('li') as HTMLElement
    expect(row.querySelector('i')).toHaveClass('bi-droplet')
    expect(row).not.toHaveClass('mirror-home__row--notready')
  })

  it('marks hot water that is not ready with the accent class', async () => {
    setup({ ...base, hotWater: { ready: false, temperature: 38 } })
    renderWithProviders('/')
    const row = (await rowText(`Warmwasser 38${NBSP}°C · nicht bereit`)).closest('li') as HTMLElement
    expect(row).toHaveClass('mirror-home__row--notready')
  })

  it('hides hot water without a temperature, and the kitchen without data', async () => {
    const api = setup({ ...base, hotWater: { ready: true }, hints: [{ type: 'frost', level: 1, text: 'Sichtbar' }] })
    renderWithProviders('/')
    await screen.findByText('Sichtbar')
    await settled(api)
    expect(screen.queryByText(/Warmwasser/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Geschirrspüler|Backofen|Geklingelt/)).not.toBeInTheDocument()
  })

  it('keeps the order hints, kitchen, doorbell, hot water, then the rooms', async () => {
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
    const rows = [...document.querySelectorAll('.mirror-home__text')].map((e) => e.textContent)
    expect(rows).toEqual(['Hinweis', 'Geschirrspüler fertig', 'Backofen noch heiß', 'Geklingelt um 10:33', `Warmwasser 50${NBSP}°C`])
    const list = document.querySelector('.mirror-home__rows') as HTMLElement
    expect(list.nextElementSibling).toHaveClass('mirror-home__rooms')
  })

  it('shows rooms with a comma temperature, a dash and status symbols', async () => {
    setup({
      ...base,
      rooms: [
        { name: 'Wohnzimmer', current: 21.24 },
        { name: 'Bad' },
        { name: 'Küche', current: 20, status: 'window' },
        { name: 'Büro', current: 22.5, status: 'boost' },
        { name: 'Flur', current: 19, status: 'fault' },
      ],
    })
    renderWithProviders('/')
    await screen.findByText('Wohnzimmer')
    const room = (name: string) => screen.getByText(name).closest('li') as HTMLElement
    expect(room('Wohnzimmer')).toHaveTextContent('21,2°')
    expect(room('Wohnzimmer').querySelector('i')).toBeNull()
    expect(room('Bad')).toHaveTextContent('–')
    expect(room('Küche')).toHaveTextContent('20,0°')
    expect(room('Küche').querySelector('i')).toHaveClass('bi-window')
    expect(room('Küche').querySelector('i')).toHaveAttribute('aria-label', 'Fenster offen')
    expect(room('Büro').querySelector('i')).toHaveClass('bi-lightning-charge')
    expect(room('Büro').querySelector('i')).toHaveAttribute('title', 'Boost')
    expect(room('Flur').querySelector('i')).toHaveClass('bi-exclamation-triangle', 'mirror-home__room-status--fault')
    expect(room('Flur').querySelector('i')).toHaveAttribute('aria-label', 'Störung')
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
  })

  it('shows an error text when the request fails', async () => {
    setup(problem(500, 'Kaputt'))
    renderWithProviders('/')
    expect(await screen.findByText('Die Daten von Home Assistant konnten nicht geladen werden.')).toHaveClass('mirror-error')
  })

  it('leaves another widget in the region visible when home assistant fails', async () => {
    setup(problem(500, 'Kaputt'), layoutOf({ bottomLeft: ['homeassistant', 'bring'] }))
    renderWithProviders('/')
    await screen.findByText('Die Daten von Home Assistant konnten nicht geladen werden.')
    await waitFor(() => expect(screen.getByText('Milch')).toBeInTheDocument())
  })
})
