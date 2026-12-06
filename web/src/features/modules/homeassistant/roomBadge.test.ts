import { describe, expect, it } from 'vitest'
import { roomBadge } from './roomBadge.ts'

const none = { heating: false, boost: false, window: false, fault: false }

describe('roomBadge', () => {
  it('has no badge for a quiet room', () => {
    expect(roomBadge(none)).toBeUndefined()
    expect(roomBadge({ ...none, mode: 'auto' })).toBeUndefined()
  })

  it.each([
    ['fault', { fault: true }, { icon: 'exclamation-triangle', label: 'Störung', dim: false, alert: true }],
    ['window', { window: true }, { icon: 'window', label: 'Fenster offen', dim: false, alert: false }],
    ['off', { mode: 'off' as const }, { label: 'Heizung aus', text: 'aus', dim: true, alert: false }],
    ['boost', { boost: true }, { icon: 'chevron-double-up', label: 'Boost', dim: false, alert: false }],
    ['heating', { heating: true }, { icon: 'fire', label: 'Heizt', dim: false, alert: false }],
  ])('maps %s', (_name, patch, want) => {
    expect(roomBadge({ ...none, ...patch })).toEqual(want)
  })

  it('shows manual mode with its end', () => {
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-12-06T20:30:00+01:00' })).toEqual({
      icon: 'hand-index',
      label: 'Handbetrieb bis 20:30',
      text: 'bis 20:30',
      dim: false,
      alert: false,
    })
  })

  it('shows manual mode without an end as plain', () => {
    expect(roomBadge({ ...none, mode: 'manual' })).toEqual({ icon: 'hand-index', label: 'Handbetrieb', text: undefined, dim: false, alert: false })
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: 'kaputt' })?.text).toBeUndefined()
  })

  it('goes by the first matching line', () => {
    const until = '2026-12-06T20:30:00+01:00'
    expect(roomBadge({ ...none, mode: 'manual', heating: true, overrideUntil: until })?.icon).toBe('hand-index')
    expect(roomBadge({ ...none, mode: 'manual', heating: true, overrideUntil: until })?.text).toBe('bis 20:30')
    expect(roomBadge({ ...none, window: true, boost: true })?.icon).toBe('window')
    expect(roomBadge({ fault: true, window: true, boost: true, heating: true, mode: 'off' })?.icon).toBe('exclamation-triangle')
    // Window beats off, manual and fault-free states: no "aus" text, not dimmed.
    const windowOff = roomBadge({ ...none, window: true, mode: 'off' })
    expect(windowOff?.icon).toBe('window')
    expect(windowOff?.label).toBe('Fenster offen')
    expect(windowOff?.dim).toBe(false)
    expect(windowOff?.text).toBeUndefined()
    const faultOff = roomBadge({ ...none, fault: true, mode: 'off' })
    expect(faultOff?.icon).toBe('exclamation-triangle')
    expect(faultOff?.label).toBe('Störung')
    expect(faultOff?.dim).toBe(false)
    expect(faultOff?.text).toBeUndefined()
    const windowManual = roomBadge({ ...none, window: true, mode: 'manual', overrideUntil: until })
    expect(windowManual?.icon).toBe('window')
    expect(windowManual?.text).toBeUndefined()
    const off = roomBadge({ ...none, mode: 'off', heating: true, boost: true })
    expect(off?.text).toBe('aus')
    expect(off?.dim).toBe(true)
    expect(roomBadge({ ...none, mode: 'manual', boost: true })?.icon).toBe('hand-index')
    expect(roomBadge({ ...none, boost: true, heating: true })?.icon).toBe('chevron-double-up')
  })

  it('formats the end in the browser time zone, without date, also after midnight', () => {
    // Vitest runs in Europe/Berlin: 23:30 UTC is 00:30 the next day.
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-12-06T23:30:00Z' })?.text).toBe('bis 00:30')
    // Summer time: the same UTC clock reads 2 hours later.
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-07-01T10:00:00Z' })?.text).toBe('bis 12:00')
    // Across the switch to summer time (2026-03-29, 02:00 -> 03:00 local).
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-03-29T00:59:00Z' })?.text).toBe('bis 01:59')
    expect(roomBadge({ ...none, mode: 'manual', overrideUntil: '2026-03-29T01:00:00Z' })?.text).toBe('bis 03:00')
  })
})
