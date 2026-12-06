import { api, unwrap } from '../../../shared/api/client.ts'
import type { components } from '../../../shared/api/schema.gen.ts'

export type MusicSettings = components['schemas']['MusicSettings']
export type DashboardMusic = components['schemas']['DashboardMusic']
export type MusicItem = components['schemas']['MusicItem']

export const musicSettingsQueryKey = ['settings', 'music'] as const
export const dashboardMusicQueryKey = ['dashboard', 'music'] as const

export async function fetchMusicSettings(): Promise<MusicSettings> {
  return unwrap(await api.GET('/api/v1/settings/music'))
}

export async function saveMusicSettings(body: MusicSettings): Promise<MusicSettings> {
  return unwrap(await api.PUT('/api/v1/settings/music', { body }))
}

export async function fetchDashboardMusic(): Promise<DashboardMusic> {
  return unwrap(await api.GET('/api/v1/dashboard/music'))
}
