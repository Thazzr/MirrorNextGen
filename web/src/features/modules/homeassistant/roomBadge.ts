import type { HomeAssistantRoom } from './api.ts'

export type RoomBadgeKind = 'fault' | 'window' | 'off' | 'manual' | 'boost' | 'heating'

export type RoomBadge = {
  kind: RoomBadgeKind
  /** Bootstrap icon without the "bi-" prefix; absent for "off". */
  icon?: string
  /** Text for aria-label and title. */
  label: string
  /** End of manual mode as HH:MM, without date. */
  until?: string
  /** Fade the temperature. */
  dim: boolean
}

type RoomState = Pick<HomeAssistantRoom, 'heating' | 'boost' | 'window' | 'fault' | 'mode' | 'overrideUntil'>

const defaultClock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' })
const targetFormat = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 })

/** What the heating does in a room, as one badge; the first matching line wins (fault, window, off, manual, boost, heating). */
export function roomBadge(room: RoomState, timeFormat: Intl.DateTimeFormat = defaultClock): RoomBadge | undefined {
  if (room.fault) return { kind: 'fault', icon: 'exclamation-triangle-fill', label: 'Störung', dim: false }
  if (room.window) return { kind: 'window', icon: 'wind', label: 'Fenster offen', dim: false }
  if (room.mode === 'off') return { kind: 'off', label: 'Heizung aus', dim: true }
  if (room.mode === 'manual') {
    const end = room.overrideUntil ? new Date(room.overrideUntil) : undefined
    // The date is left out on purpose, also when the end lies after midnight.
    const until = end && !Number.isNaN(end.getTime()) ? timeFormat.format(end) : undefined
    return { kind: 'manual', icon: 'hand-index', label: until ? `Handbetrieb bis ${until}` : 'Handbetrieb', until, dim: false }
  }
  if (room.boost) return { kind: 'boost', icon: 'chevron-double-up', label: 'Boost', dim: false }
  if (room.heating) return { kind: 'heating', icon: 'fire', label: 'Heizt', dim: false }
  return undefined
}

/** The small line below the temperature; a room without badge shows its target, without target no line. */
export function roomNote(badge: RoomBadge | undefined, target: number | undefined): string | undefined {
  const t = target !== undefined ? `${targetFormat.format(target)}°` : undefined
  switch (badge?.kind) {
    case 'fault':
      return 'Störung'
    case 'window':
      return 'Fenster offen'
    case 'off':
      return 'aus'
    case 'manual':
      if (t && badge.until) return `Hand ${t} bis ${badge.until}`
      if (t) return `Hand ${t}`
      return badge.until ? `Hand bis ${badge.until}` : 'Handbetrieb'
    case 'boost':
      return t ? `Boost auf ${t}` : 'Boost'
    case 'heating':
      return t ? `heizt auf ${t}` : 'heizt'
    default:
      return t ? `Soll ${t}` : undefined
  }
}
