import { api, unwrap } from '../../../shared/api/client.ts'
import type { components } from '../../../shared/api/schema.gen.ts'

export type HomeAssistantSettings = components['schemas']['HomeAssistantSettings']
export type HomeAssistantSettingsUpdate = components['schemas']['HomeAssistantSettingsUpdate']
export type HomeAssistantTestResult = components['schemas']['HomeAssistantTestResult']
export type DashboardHomeAssistant = components['schemas']['DashboardHomeAssistant']
export type HomeAssistantHint = components['schemas']['HomeAssistantHint']
export type HomeAssistantRoom = components['schemas']['HomeAssistantRoom']

export const homeAssistantSettingsQueryKey = ['settings', 'homeassistant'] as const
export const dashboardHomeAssistantQueryKey = ['dashboard', 'homeassistant'] as const

export async function fetchHomeAssistantSettings(): Promise<HomeAssistantSettings> {
  return unwrap(await api.GET('/api/v1/settings/homeassistant'))
}

export async function saveHomeAssistantSettings(body: HomeAssistantSettingsUpdate): Promise<HomeAssistantSettings> {
  return unwrap(await api.PUT('/api/v1/settings/homeassistant', { body }))
}

export async function testHomeAssistant(body: HomeAssistantSettingsUpdate): Promise<HomeAssistantTestResult> {
  return unwrap(await api.POST('/api/v1/settings/homeassistant/test', { body }))
}

export async function fetchDashboardHomeAssistant(): Promise<DashboardHomeAssistant> {
  return unwrap(await api.GET('/api/v1/dashboard/homeassistant'))
}
