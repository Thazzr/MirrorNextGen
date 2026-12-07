import { describe, expect, it } from 'vitest'
import { roomBadge, roomNote } from './roomBadge.ts'

const none = { heating: false, boost: false, window: false, fault: false }

describe('roomBadge', () => {
  it('has no badge for a quiet room', () => {
    expect(roomBadge(none)).toBeUndefined()
    expect(roomBadge({ ...none, mode: 'auto' })).toBeUndefined()
  })

  it.each([
    ['fault', { fault: true }, { kind: 'fault', icon: 'exclamation-triangle-fill', label: 'Störung', dim: false }],
    ['window', { window: true }, { kind: 'window', icon: 'wind', label: 'Fenster offen', dim: false }],
    ['off', { mode: 'off' as const }, { kind: 'off', label: 'Heizung aus', dim: true }],
    ['boost', { boost: true }, { kind: 'boost', icon: 'chevron-double-up', label: 'Boost', dim: false }],
    ['heating', { heating: true }, { kind: 'heating', icon: 'fire', label: 'Heizt', dim: false }],
  ])('maps %s', (_name, patch, want) => {
    expect(roomBadge({ ...none, ...patch })).toEqual(want)
  })

  it('shows manual mode with its end', () => {
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-12-06T20:30:00+01:00' })).toEqual({
      kind: 'manual',
      icon: 'hand-index',
      label: 'Handbetrieb bis 20:30',
      until: '20:30',
      dim: false,
    })
  })

  it('shows manual mode without an end as plain', () => {
    expect(roomBadge({ ...none, mode: 'manual' })).toEqual({ kind: 'manual', icon: 'hand-index', label: 'Handbetrieb', until: undefined, dim: false })
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: 'kaputt' })?.until).toBeUndefined()
  })

  it('goes by the first matching line', () => {
    const until = '2026-12-06T20:30:00+01:00'
    expect(roomBadge({ fault: true, window: true, boost: true, heating: true, mode: 'off' })?.kind).toBe('fault')
    expect(roomBadge({ ...none, fault: true, mode: 'off' })?.dim).toBe(false)
    expect(roomBadge({ ...none, window: true, boost: true })?.kind).toBe('window')
    // Window beats off: not dimmed.
    expect(roomBadge({ ...none, window: true, mode: 'off' })).toMatchObject({ kind: 'window', dim: false })
    expect(roomBadge({ ...none, window: true, mode: 'manual', overrideUntil: until })?.kind).toBe('window')
    expect(roomBadge({ ...none, mode: 'off', heating: true, boost: true })).toMatchObject({ kind: 'off', dim: true })
    expect(roomBadge({ ...none, mode: 'manual', heating: true, overrideUntil: until })?.kind).toBe('manual')
    expect(roomBadge({ ...none, mode: 'manual', boost: true })?.kind).toBe('manual')
    expect(roomBadge({ ...none, boost: true, heating: true })?.kind).toBe('boost')
  })

  it('formats the end in the browser time zone, without date, also after midnight', () => {
    // Vitest runs in Europe/Berlin: 23:30 UTC is 00:30 the next day.
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-12-06T23:30:00Z' })?.until).toBe('00:30')
    // Summer time: the same UTC clock reads 2 hours later.
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-07-01T10:00:00Z' })?.until).toBe('12:00')
    // Across the switch to summer time (2026-03-29, 02:00 -> 03:00 local).
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-03-29T00:59:00Z' })?.until).toBe('01:59')
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-03-29T01:00:00Z' })?.until).toBe('03:00')
  })
})

describe('roomNote', () => {
  const manual = roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-12-06T20:30:00+01:00' })
  it.each([
    ['fault', roomBadge({ ...none, fault: true }), 21, 'Störung'],
    ['window', roomBadge({ ...none, window: true }), 21, 'Fenster offen'],
    ['off', roomBadge({ ...none, mode: 'off' }), 5, 'aus'],
    ['manual with target and end', manual, 23, 'Hand 23° bis 20:30'],
    ['manual with fractional target and end', manual, 21.5, 'Hand 21,5° bis 20:30'],
    ['manual with target only', roomBadge({ ...none, mode: 'manual' }), 23, 'Hand 23°'],
    ['manual with end only', manual, undefined, 'Hand bis 20:30'],
    ['manual without target and end', roomBadge({ ...none, mode: 'manual' }), undefined, 'Handbetrieb'],
    ['boost', roomBadge({ ...none, boost: true }), 22, 'Boost auf 22°'],
    ['boost without target', roomBadge({ ...none, boost: true }), undefined, 'Boost'],
    ['heating', roomBadge({ ...none, heating: true }), 21.5, 'heizt auf 21,5°'],
    ['heating without target', roomBadge({ ...none, heating: true }), undefined, 'heizt'],
    ['quiet', undefined, 21, 'Soll 21°'],
    ['quiet fraction', undefined, 21.5, 'Soll 21,5°'],
    ['quiet without target', undefined, undefined, undefined],
  ])('writes the note for %s', (_name, badge, target, want) => {
    expect(roomNote(badge, target)).toBe(want)
  })
})
