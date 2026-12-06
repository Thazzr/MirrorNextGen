import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { authedSession, info, json, mockApi, problem, type Handler } from '../../test/mockApi.ts'
import { expectSinglePageTitle } from '../../test/pageTitle.ts'
import { preloadAdmin } from '../../test/preloadAdmin.ts'
import { renderWithProviders } from '../../test/renderWithProviders.tsx'
import { dashboardMusicQueryKey } from '../modules/music/api.ts'
import { musicLine } from '../modules/music/admin/status.ts'

preloadAdmin()
afterEach(() => vi.unstubAllGlobals())

const stored = { maxHeight: 720, pausedHideMinutes: 15 }

function arrange(put?: Handler, settings: object = stored) {
  // The server answers with what it stored last.
  let current = settings
  return mockApi({
    'GET /api/v1/auth/session': () => json(authedSession),
    'GET /api/v1/info': () => json(info),
    'GET /api/v1/settings/music': () => json(current),
    ...(put
      ? {
          'PUT /api/v1/settings/music': async (call) => {
            const response = await (typeof put === 'function' ? put(call) : put.clone())
            if (response.ok) current = call.body as object
            return response
          },
        }
      : {}),
  })
}

async function open() {
  const view = renderWithProviders('/admin/music')
  await screen.findByLabelText('Höchsthöhe')
  return view
}

const bar = () => screen.queryByRole('region', { name: 'Ungespeicherte Änderungen' })
const save = () => userEvent.click(within(bar()!).getByRole('button', { name: 'Speichern' }))
const putsOf = (api: ReturnType<typeof arrange>) => api.callsTo('PUT /api/v1/settings/music')

describe('music page', () => {
  it('loads the values with their descriptions and has one h1', async () => {
    arrange()
    await open()
    expectSinglePageTitle('Musik')
    expect(screen.getByRole('heading', { level: 2, name: 'Größe' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Pausierte Wiedergaben' })).toBeInTheDocument()
    expect(screen.getByLabelText('Höchsthöhe')).toHaveValue('720 px')
    expect(screen.getByLabelText('Pausierte ausblenden nach')).toHaveValue('15 min')
    expect(screen.getByText('Musik füllt die Breite seiner Region. Mit mehreren Wiedergaben ist es so hoch wie breit, höchstens so hoch; eine einzelne steht quer und braucht etwa die Hälfte.')).toBeInTheDocument()
    expect(screen.getByText('0 = pausierte nie zeigen')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Übersicht/ })).toBeInTheDocument()
    expect(bar()).not.toBeInTheDocument()
  })

  it('shows the bar with the first change, names the field and saves both values', async () => {
    const api = arrange((call) => json(call.body))
    await open()
    const height = screen.getByLabelText('Höchsthöhe')
    await userEvent.clear(height)
    await userEvent.type(height, '900')
    expect(bar()).toHaveTextContent('Ungespeicherte Änderungen: Höchsthöhe')
    await save()
    await waitFor(() => expect(putsOf(api)).toHaveLength(1))
    expect(putsOf(api)[0].body).toEqual({ maxHeight: 900, pausedHideMinutes: 15 })
    await waitFor(() => expect(bar()).not.toBeInTheDocument())
  })

  it('sends a changed paused rule with the unchanged height', async () => {
    const api = arrange((call) => json(call.body))
    await open()
    const minutes = screen.getByLabelText('Pausierte ausblenden nach')
    await userEvent.clear(minutes)
    await userEvent.type(minutes, '0')
    expect(bar()).toHaveTextContent('Pausierte ausblenden')
    await save()
    await waitFor(() => expect(putsOf(api)).toHaveLength(1))
    expect(putsOf(api)[0].body).toEqual({ maxHeight: 720, pausedHideMinutes: 0 })
  })

  it('shows the field error of the server at the field and keeps the input', async () => {
    arrange(() => problem(400, 'Ungültig', { errors: { maxHeight: 'Die Höhe muss zwischen 320 und 2560 liegen.' } }))
    await open()
    const height = screen.getByLabelText('Höchsthöhe')
    await userEvent.clear(height)
    await userEvent.type(height, '100')
    await save()
    expect(await screen.findByText('Die Höhe muss zwischen 320 und 2560 liegen.')).toBeInTheDocument()
    expect(screen.getByLabelText('Höchsthöhe')).toHaveValue('100 px')
    expect(bar()).toBeInTheDocument()
  })

  it('shows the server error of the paused rule at its field', async () => {
    arrange(() => problem(400, 'Ungültig', { errors: { pausedHideMinutes: 'Die Zeit muss zwischen 0 und 240 liegen.' } }))
    await open()
    const minutes = screen.getByLabelText('Pausierte ausblenden nach')
    await userEvent.clear(minutes)
    await userEvent.type(minutes, '999')
    await save()
    expect(await screen.findByText('Die Zeit muss zwischen 0 und 240 liegen.')).toBeInTheDocument()
    expect(screen.getByLabelText('Pausierte ausblenden nach')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Höchsthöhe')).not.toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Pausierte ausblenden nach')).toHaveValue('999 min')
  })

  it('discards the changes', async () => {
    arrange()
    await open()
    const height = screen.getByLabelText('Höchsthöhe')
    await userEvent.clear(height)
    await userEvent.type(height, '900')
    await userEvent.click(within(bar()!).getByRole('button', { name: 'Verwerfen' }))
    expect(screen.getByLabelText('Höchsthöhe')).toHaveValue('720 px')
    expect(bar()).not.toBeInTheDocument()
  })

  it('invalidates the dashboard query after saving', async () => {
    arrange((call) => json(call.body))
    const view = await open()
    view.queryClient.setQueryData(dashboardMusicQueryKey, { maxHeight: 720, refreshSeconds: 30, items: [] })
    expect(view.queryClient.getQueryState(dashboardMusicQueryKey)?.isInvalidated).toBe(false)
    const height = screen.getByLabelText('Höchsthöhe')
    await userEvent.clear(height)
    await userEvent.type(height, '900')
    await save()
    await waitFor(() => expect(view.queryClient.getQueryState(dashboardMusicQueryKey)?.isInvalidated).toBe(true))
  })

  it('shows a load error', async () => {
    mockApi({
      'GET /api/v1/auth/session': () => json(authedSession),
      'GET /api/v1/info': () => json(info),
      'GET /api/v1/settings/music': () => problem(500, 'Kaputt'),
    })
    renderWithProviders('/admin/music')
    expect(await screen.findByText('Die Einstellungen konnten nicht geladen werden.')).toBeInTheDocument()
  })
})

describe('music tile status', () => {
  it('names the height and the paused rule', () => {
    expect(musicLine({ maxHeight: 720, pausedHideMinutes: 15 })).toBe('Höchstens 720 px hoch · Pausierte 15 min')
    expect(musicLine({ maxHeight: 900, pausedHideMinutes: 0 })).toBe('Höchstens 900 px hoch · Pausierte aus')
  })

  it('says "Status nicht verfügbar" on the tile when the settings call fails', async () => {
    mockApi({
      'GET /api/v1/auth/session': () => json(authedSession),
      'GET /api/v1/info': () => json(info),
      'GET /api/v1/settings/music': () => problem(500, 'Kaputt'),
    })
    renderWithProviders('/admin')
    const tile = await screen.findByRole('link', { name: /^Musik/ })
    expect(await within(tile).findByText('Status nicht verfügbar')).toBeInTheDocument()
  })

  it('shows the state on the overview tile', async () => {
    arrange()
    renderWithProviders('/admin')
    const tile = await screen.findByRole('link', { name: /^Musik/ })
    expect(await within(tile).findByText('Höchstens 720 px hoch · Pausierte 15 min')).toBeInTheDocument()
    expect(tile).toHaveAttribute('href', '/admin/music')
  })
})
