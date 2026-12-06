import { useQuery } from '@tanstack/react-query'
import {
  dashboardHomeAssistantQueryKey,
  fetchDashboardHomeAssistant,
  fetchHomeAssistantSettings,
  homeAssistantSettingsQueryKey,
  type DashboardHomeAssistant,
  type HomeAssistantSettings,
} from '../api.ts'

/** One line about the connection, e.g. "Verbunden · Bildschirm aus bei Abwesenheit". */
export function homeAssistantLine(settings: HomeAssistantSettings, dashboard: DashboardHomeAssistant): string {
  if (settings.url.trim() === '') return 'Nicht eingerichtet'
  let state: string
  if (!settings.hasToken) state = 'Token fehlt'
  else if (dashboard.error) state = `Fehler: ${dashboard.error}`
  else if (dashboard.updatedAt) state = 'Verbunden'
  else state = 'Eingerichtet'
  return settings.displayOffWhenAway ? `${state} · Bildschirm aus bei Abwesenheit` : state
}

export function useHomeAssistantTileStatus() {
  const settings = useQuery({ queryKey: homeAssistantSettingsQueryKey, queryFn: fetchHomeAssistantSettings })
  const dashboard = useQuery({ queryKey: dashboardHomeAssistantQueryKey, queryFn: fetchDashboardHomeAssistant })
  if (settings.isPending || dashboard.isPending) return { loading: true as const }
  if (settings.isError || dashboard.isError) return { loading: false as const, text: 'Status nicht verfügbar' }
  return { loading: false as const, text: homeAssistantLine(settings.data, dashboard.data) }
}
