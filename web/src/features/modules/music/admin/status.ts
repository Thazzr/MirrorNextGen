import { useQuery } from '@tanstack/react-query'
import { fetchMusicSettings, musicSettingsQueryKey, type MusicSettings } from '../api.ts'

/** Tile text, e.g. "Höchstens 720 px hoch · Pausierte 15 min"; 0 minutes means paused playback is never shown. */
export function musicLine(settings: MusicSettings): string {
  const paused = settings.pausedHideMinutes === 0 ? 'aus' : `${settings.pausedHideMinutes} min`
  return `Höchstens ${settings.maxHeight} px hoch · Pausierte ${paused}`
}

export function useMusicTileStatus() {
  const query = useQuery({ queryKey: musicSettingsQueryKey, queryFn: fetchMusicSettings })
  if (query.isPending) return { loading: true as const }
  if (query.isError) return { loading: false as const, text: 'Status nicht verfügbar' }
  return { loading: false as const, text: musicLine(query.data) }
}
