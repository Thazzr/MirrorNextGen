import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { notifications } from '@mantine/notifications'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { authedSession, info, json, mockApi, problem, type Handler } from '../../test/mockApi.ts'
import { expectSinglePageTitle } from '../../test/pageTitle.ts'
import { preloadAdmin } from '../../test/preloadAdmin.ts'
import { renderWithProviders } from '../../test/renderWithProviders.tsx'
import { dashboardHomeAssistantQueryKey } from '../modules/homeassistant/api.ts'
import { homeAssistantLine } from '../modules/homeassistant/admin/status.ts'

preloadAdmin()
afterEach(() => {
  vi.unstubAllGlobals()
  // The notification store is global: a "Gespeichert." toast must not leak into the next test's alert queries.
  notifications.clean()
})

const stored = { url: 'http://10.10.20.10:8123', hasToken: true, entityId: 'sensor.spiegel', displayOffWhenAway: false, refreshSeconds: 30, hotWaterMin: 20, hotWaterMax: 60 }
const unchanged = { url: stored.url, entityId: stored.entityId, displayOffWhenAway: false, refreshSeconds: 30, hotWaterMin: 20, hotWaterMax: 60 }

function arrange(over: Record<string, Handler> = {}, settings: object = stored) {
  return mockApi({
    'GET /api/v1/auth/session': () => json(authedSession),
    'GET /api/v1/info': () => json(info),
    'GET /api/v1/settings/homeassistant': () => json(settings),
    'PUT /api/v1/settings/homeassistant': (call) => json({ ...stored, ...(call.body as object), token: undefined, clearToken: undefined, hasToken: true }),
    'POST /api/v1/settings/homeassistant/test': () => json({ ok: true, present: true, message: 'Verbunden – jemand ist zuhause.' }),
    'GET /api/v1/dashboard/homeassistant': () => json({ configured: true, updatedAt: '2026-12-06T09:00:00+00:00', hints: [], rooms: [] }),
    ...over,
  })
}

async function open() {
  const view = renderWithProviders('/admin/homeassistant')
  await screen.findByLabelText('Adresse')
  return view
}

const bar = () => screen.queryByRole('region', { name: 'Ungespeicherte Änderungen' })
const save = () => userEvent.click(within(bar()!).getByRole('button', { name: 'Speichern' }))
const putsOf = (api: ReturnType<typeof arrange>) => api.callsTo('PUT /api/v1/settings/homeassistant')
const testsOf = (api: ReturnType<typeof arrange>) => api.callsTo('POST /api/v1/settings/homeassistant/test')
const colour = (el: HTMLElement) => el.closest('.mantine-Alert-root')?.getAttribute('style') ?? ''
const runTest = () => userEvent.click(screen.getByRole('button', { name: 'Verbindung testen' }))

describe('home assistant page', () => {
  it('loads the values, has one h1, the three h2 sections and a back link', async () => {
    arrange()
    await open()
    expectSinglePageTitle('Home Assistant')
    expect(screen.getByRole('link', { name: '← Übersicht' })).toHaveAttribute('href', '/admin')
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Verbindung', 'Anzeige', 'Warmwasser'])
    expect(screen.getByLabelText('Adresse')).toHaveValue(stored.url)
    expect(screen.getByLabelText('Adresse')).toHaveAttribute('placeholder', 'http://10.10.20.10:8123')
    expect(screen.getByLabelText('Token')).toHaveValue('')
    expect(screen.getByLabelText('Token')).toHaveAttribute('placeholder', 'Gespeichert – leer lassen zum Behalten')
    expect(screen.getByLabelText('Sensor')).toHaveValue('sensor.spiegel')
    expect(screen.getByRole('switch', { name: /Bildschirm aus, wenn niemand zuhause/ })).not.toBeChecked()
    expect(screen.getByLabelText('Abfrageintervall')).toHaveValue('30 Sekunden')
    expect(screen.getByLabelText('Leer bei')).toHaveValue('20 °C')
    expect(screen.getByLabelText('Voll bei')).toHaveValue('60 °C')
    expect(bar()).not.toBeInTheDocument()
  })

  it('explains the polling interval as the fallback of the live connection', async () => {
    arrange()
    await open()
    expect(
      screen.getByText(
        'Änderungen kommen über die Live-Verbindung sofort an. Zusätzlich fragt der Spiegel in diesem Abstand nach – als Rückfall, falls die Live-Verbindung nicht steht (10 bis 300 Sekunden).',
      ),
    ).toBeInTheDocument()
  })

  it('shows the load error', async () => {
    arrange({ 'GET /api/v1/settings/homeassistant': () => problem(500, 'Kaputt') })
    renderWithProviders('/admin/homeassistant')
    expect(await screen.findByText('Die Einstellungen konnten nicht geladen werden.')).toBeInTheDocument()
  })

  it('leaves the token out of the body when it is unchanged and trims url and sensor', async () => {
    const api = arrange()
    await open()
    await userEvent.clear(screen.getByLabelText('Adresse'))
    await userEvent.type(screen.getByLabelText('Adresse'), ' http://ha.local:8123 ')
    await userEvent.type(screen.getByLabelText('Sensor'), ' ')
    expect(bar()).toHaveTextContent('Ungespeicherte Änderungen: Adresse')
    await save()
    await waitFor(() => expect(putsOf(api)).toHaveLength(1))
    const body = putsOf(api)[0].body as Record<string, unknown>
    expect(body).toEqual({ ...unchanged, url: 'http://ha.local:8123' })
    expect('token' in body).toBe(false)
    expect('clearToken' in body).toBe(false)
    expect(putsOf(api)[0].csrf).toBe('tok-123')
  })

  it('sends a typed token', async () => {
    const api = arrange()
    await open()
    await userEvent.type(screen.getByLabelText('Token'), 'geheim')
    expect(bar()).toHaveTextContent('Ungespeicherte Änderungen: Token')
    await save()
    await waitFor(() => expect(putsOf(api)).toHaveLength(1))
    expect(putsOf(api)[0].body).toEqual({ ...unchanged, token: 'geheim' })
  })

  it('"Token entfernen" sends clearToken and no token', async () => {
    const api = arrange()
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Token entfernen' }))
    await save()
    await waitFor(() => expect(putsOf(api)).toHaveLength(1))
    expect(putsOf(api)[0].body).toEqual({ ...unchanged, clearToken: true })
  })

  it('names every changed area in the bar', async () => {
    arrange()
    await open()
    await userEvent.type(screen.getByLabelText('Adresse'), '/')
    await userEvent.type(screen.getByLabelText('Token'), 'x')
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await userEvent.click(screen.getByRole('switch', { name: /Bildschirm aus, wenn niemand zuhause/ }))
    await userEvent.clear(screen.getByLabelText('Abfrageintervall'))
    await userEvent.type(screen.getByLabelText('Abfrageintervall'), '60')
    expect(bar()).toHaveTextContent('Ungespeicherte Änderungen: Adresse, Token, Sensor, Bildschirm aus bei Abwesenheit, Abfrageintervall')
  })

  it('names the hot water scale in the bar and sends both values', async () => {
    const api = arrange()
    await open()
    await userEvent.clear(screen.getByLabelText('Leer bei'))
    await userEvent.type(screen.getByLabelText('Leer bei'), '30')
    expect(bar()).toHaveTextContent('Ungespeicherte Änderungen: Warmwasser')
    await userEvent.clear(screen.getByLabelText('Voll bei'))
    await userEvent.type(screen.getByLabelText('Voll bei'), '55')
    await save()
    await waitFor(() => expect(putsOf(api)).toHaveLength(1))
    expect(putsOf(api)[0].body).toEqual({ ...unchanged, hotWaterMin: 30, hotWaterMax: 55 })
  })

  it.each(['Leer bei', 'Voll bei'])('refuses an empty "%s" at its field and sends nothing', async (label) => {
    const api = arrange()
    await open()
    await userEvent.clear(screen.getByLabelText(label))
    await save()
    expect(await screen.findByText('Gib eine Zahl ein.')).toBeInTheDocument()
    expect(screen.getByLabelText(label)).toHaveAttribute('aria-invalid', 'true')
    expect(putsOf(api)).toHaveLength(0)
  })

  it('shows a server error of the hot water scale at its field', async () => {
    arrange({
      'PUT /api/v1/settings/homeassistant': () =>
        problem(400, 'Ungültig', { errors: { hotWaterMax: '„Voll bei“ muss mindestens 5 °C über „Leer bei“ liegen.' } }),
    })
    await open()
    await userEvent.clear(screen.getByLabelText('Voll bei'))
    await userEvent.type(screen.getByLabelText('Voll bei'), '22')
    await save()
    expect(await screen.findByText('„Voll bei“ muss mindestens 5 °C über „Leer bei“ liegen.')).toBeInTheDocument()
    expect(screen.getByLabelText('Voll bei')).toHaveValue('22 °C')
    expect(screen.getByLabelText('Voll bei')).toHaveAttribute('aria-invalid', 'true')
  })

  it('shows server errors on the fields and keeps what was typed', async () => {
    arrange({
      'PUT /api/v1/settings/homeassistant': () =>
        problem(400, 'Ungültig', { errors: { url: 'Gib eine Adresse mit http:// ein.', entityId: 'Das ist keine Entität.', refreshSeconds: 'Erlaubt sind 10 bis 300 Sekunden.' } }),
    })
    await open()
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await save()
    expect(await screen.findByText('Gib eine Adresse mit http:// ein.')).toBeInTheDocument()
    expect(screen.getByText('Das ist keine Entität.')).toBeInTheDocument()
    expect(screen.getByText('Erlaubt sind 10 bis 300 Sekunden.')).toBeInTheDocument()
    expect(screen.getByLabelText('Sensor')).toHaveValue('sensor.spiegelx')
    expect(bar()).toBeInTheDocument()
  })

  it('discards the changes', async () => {
    arrange()
    await open()
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await userEvent.click(within(bar()!).getByRole('button', { name: 'Verwerfen' }))
    expect(screen.getByLabelText('Sensor')).toHaveValue('sensor.spiegel')
    expect(bar()).not.toBeInTheDocument()
  })

  it('asks before leaving with unsaved changes', async () => {
    arrange()
    const { router } = await open()
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await userEvent.click(screen.getByRole('link', { name: '← Übersicht' }))
    expect(router.state.location.pathname).toBe('/admin/homeassistant')
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('reloads the settings after saving', async () => {
    const api = arrange()
    await open()
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await save()
    await waitFor(() => expect(putsOf(api)).toHaveLength(1))
    await waitFor(() => expect(api.callsTo('GET /api/v1/settings/homeassistant').length).toBeGreaterThan(1))
  })

  it('invalidates the dashboard query after saving', async () => {
    const api = arrange()
    const { queryClient } = await open()
    // Seed it by hand: the query is only active on the overview, so no observer would refetch it here.
    queryClient.setQueryData(dashboardHomeAssistantQueryKey, { configured: true, updatedAt: '2026-12-06T09:00:00+00:00', hints: [], rooms: [] })
    expect(queryClient.getQueryState(dashboardHomeAssistantQueryKey)?.isInvalidated).toBe(false)
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await save()
    await waitFor(() => expect(putsOf(api)).toHaveLength(1))
    await waitFor(() => expect(queryClient.getQueryState(dashboardHomeAssistantQueryKey)?.isInvalidated).toBe(true))
  })

  it('shows a save error without field errors in the bar and keeps what was typed', async () => {
    arrange({ 'PUT /api/v1/settings/homeassistant': () => problem(500, 'Kaputt', { detail: 'Interner Fehler.' }) })
    await open()
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await save()
    await waitFor(() => expect(bar()).toHaveTextContent('Interner Fehler.'))
    expect(screen.getByLabelText('Sensor')).toHaveValue('sensor.spiegelx')
  })
})

describe('home assistant connection test', () => {
  it('shows a green hint with the message and sends the form values without saving', async () => {
    const api = arrange()
    await open()
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await runTest()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Verbunden – jemand ist zuhause.')
    expect(colour(alert)).toContain('--mantine-color-green-')
    expect(testsOf(api)).toHaveLength(1)
    expect(testsOf(api)[0].body).toEqual({ ...unchanged, entityId: 'sensor.spiegelx' })
    expect(putsOf(api)).toHaveLength(0)
    // The bar of unsaved changes stays as it was.
    expect(bar()).toHaveTextContent('Ungespeicherte Änderungen: Sensor')
  })

  it('shows the absent case as success too', async () => {
    arrange({ 'POST /api/v1/settings/homeassistant/test': () => json({ ok: true, present: false, message: 'Verbunden – niemand ist zuhause.' }) })
    await open()
    await runTest()
    expect(await screen.findByRole('alert')).toHaveTextContent('Verbunden – niemand ist zuhause.')
  })

  it.each([
    ['unreachable', 'Home Assistant ist nicht erreichbar.'],
    ['unauthorized', 'Das Token wurde abgelehnt.'],
    ['not_found', 'Die Entität wurde nicht gefunden.'],
    ['invalid', 'Die Daten der Entität sind ungültig.'],
  ])('shows the message of the failure kind %s', async (errorKind, message) => {
    arrange({ 'POST /api/v1/settings/homeassistant/test': () => json({ ok: false, errorKind, message }) })
    await open()
    await runTest()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(message)
    expect(colour(alert)).toContain('--mantine-color-red-')
  })

  it('sends the token only when typed', async () => {
    const api = arrange()
    await open()
    await runTest()
    await waitFor(() => expect(testsOf(api)).toHaveLength(1))
    expect('token' in (testsOf(api)[0].body as object)).toBe(false)
    await userEvent.type(screen.getByLabelText('Token'), 'neu')
    await runTest()
    await waitFor(() => expect(testsOf(api)).toHaveLength(2))
    expect(testsOf(api)[1].body).toEqual({ ...unchanged, token: 'neu' })
  })

  it('shows field errors of a 400 on the fields with a red hint', async () => {
    arrange({ 'POST /api/v1/settings/homeassistant/test': () => problem(400, 'Ungültig', { errors: { url: 'Gib eine Adresse mit http:// ein.' } }) })
    await open()
    await runTest()
    expect(await screen.findByText('Gib eine Adresse mit http:// ein.')).toBeInTheDocument()
    expect(screen.getByText('Bitte prüfe die markierten Felder.')).toBeInTheDocument()
  })

  it('shows the message of a server failure', async () => {
    arrange({ 'POST /api/v1/settings/homeassistant/test': () => problem(500, 'Kaputt', { detail: 'Interner Fehler.' }) })
    await open()
    await runTest()
    expect(await screen.findByRole('alert')).toHaveTextContent('Interner Fehler.')
  })

  it('removes the result as soon as a field changes', async () => {
    arrange()
    await open()
    await runTest()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Sensor'), 'x')
    await waitFor(() => expect(screen.queryByText('Verbunden – jemand ist zuhause.')).not.toBeInTheDocument())
  })
})

describe('homeAssistantLine', () => {
  const settings = { ...stored }
  const connected = { configured: true, updatedAt: '2026-12-06T09:00:00+00:00', hints: [], rooms: [] }
  const away = ' · Bildschirm aus bei Abwesenheit'
  it.each([
    [{ ...settings, url: '' }, connected, 'Nicht eingerichtet'],
    [{ ...settings, url: '', displayOffWhenAway: true }, connected, 'Nicht eingerichtet'],
    [{ ...settings, hasToken: false }, connected, 'Token fehlt'],
    [settings, { ...connected, updatedAt: undefined, error: 'Home Assistant ist nicht erreichbar.' }, 'Fehler: Home Assistant ist nicht erreichbar.'],
    [settings, connected, 'Verbunden'],
    [settings, { ...connected, updatedAt: undefined }, 'Eingerichtet'],
    [{ ...settings, hasToken: false }, { ...connected, updatedAt: undefined, error: 'x' }, 'Token fehlt'],
    [{ ...settings, displayOffWhenAway: true }, connected, `Verbunden${away}`],
    [{ ...settings, displayOffWhenAway: true, hasToken: false }, connected, `Token fehlt${away}`],
    [{ ...settings, displayOffWhenAway: true }, { ...connected, updatedAt: undefined }, `Eingerichtet${away}`],
  ])('describes %j with %j as "%s"', (s, d, expected) => {
    expect(homeAssistantLine(s, d)).toBe(expected)
  })
})

describe('home assistant tile', () => {
  it('shows the status on the overview tile and links to the page', async () => {
    arrange({}, { ...stored, displayOffWhenAway: true })
    renderWithProviders('/admin')
    const tile = await screen.findByRole('link', { name: /^Home Assistant/ })
    expect(tile).toHaveAttribute('href', '/admin/homeassistant')
    expect(await within(tile).findByText('Verbunden · Bildschirm aus bei Abwesenheit')).toBeInTheDocument()
  })

  it('says the status is unavailable when a query fails', async () => {
    arrange({ 'GET /api/v1/dashboard/homeassistant': () => problem(500, 'Kaputt') })
    renderWithProviders('/admin')
    const tile = await screen.findByRole('link', { name: /^Home Assistant/ })
    expect(await within(tile).findByText('Status nicht verfügbar')).toBeInTheDocument()
  })
})
