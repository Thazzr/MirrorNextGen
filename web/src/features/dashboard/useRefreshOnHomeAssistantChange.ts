import { dashboardHomeAssistantQueryKey } from '../modules/homeassistant/api.ts'
import { dashboardMusicQueryKey } from '../modules/music/api.ts'
import { useRefreshOnChange } from './useRefreshOnChange.ts'

const homeAssistantData = [dashboardHomeAssistantQueryKey, dashboardMusicQueryKey]

/**
 * Reloads the Zuhause and music widgets as soon as the server reports new Home Assistant data, so a track
 * change shows within one kiosk-state poll. Other widgets keep their own intervals.
 */
export function useRefreshOnHomeAssistantChange(revision: string | undefined) {
  useRefreshOnChange(revision, homeAssistantData)
}
