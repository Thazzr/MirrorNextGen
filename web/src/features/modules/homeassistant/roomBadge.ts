import type { HomeAssistantRoom } from './api.ts'

export type RoomBadge = {
  /** Bootstrap icon without the "bi-" prefix; absent for "off". */
  icon?: string
  /** Text for aria-label and title. */
  label: string
  /** Small line below the temperatures. */
  text?: string
  /** Fade the temperatures. */
  dim: boolean
  /** Draw the icon in white instead of grey. */
  alert: boolean
}

type RoomState = Pick<HomeAssistantRoom, 'heating' | 'boost' | 'window' | 'fault' | 'mode' | 'overrideUntil'>

const defaultClock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' })

/** What the heating does in a room, as one badge; the first matching line wins (fault, window, off, manual, boost, heating). */
export function roomBadge(room: RoomState, timeFormat: Intl.DateTimeFormat = defaultClock): RoomBadge | undefined {
  if (room.fault) return { icon: 'exclamation-triangle', label: 'Störung', dim: false, alert: true }
  if (room.window) return { icon: 'window', label: 'Fenster offen', dim: false, alert: false }
  if (room.mode === 'off') return { label: 'Heizung aus', text: 'aus', dim: true, alert: false }
  if (room.mode === 'manual') {
    const until = room.overrideUntil ? new Date(room.overrideUntil) : undefined
    // The date is left out on purpose, also when the end lies after midnight.
    const clock = until && !Number.isNaN(until.getTime()) ? timeFormat.format(until) : undefined
    return {
      icon: 'hand-index',
      label: clock ? `Handbetrieb bis ${clock}` : 'Handbetrieb',
      text: clock ? `bis ${clock}` : undefined,
      dim: false,
      alert: false,
    }
  }
  if (room.boost) return { icon: 'chevron-double-up', label: 'Boost', dim: false, alert: false }
  if (room.heating) return { icon: 'fire', label: 'Heizt', dim: false, alert: false }
  return undefined
}
