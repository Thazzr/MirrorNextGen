import { useRefreshOnChange } from './useRefreshOnChange.ts'

const allDashboardData = [['dashboard']] as const

/**
 * Reloads all dashboard data as soon as the server's settings revision changes, so an admin change shows
 * up within one kiosk-state poll instead of after the slowest widget interval.
 */
export function useRefreshOnSettingsChange(revision: string | undefined) {
  useRefreshOnChange(revision, allDashboardData)
}
