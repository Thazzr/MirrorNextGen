import { describe, expect, it } from 'vitest'
import { formatTime, progress } from './progress.ts'

const at = '2026-12-06T09:00:00Z'
const now = Date.parse(at)

describe('progress', () => {
  it.each([
    ['extrapolates a playing track from positionAt', 60, at, 288, 'playing', now + 5_000, 65],
    ['rounds down', 60, at, 288, 'playing', now + 5_900, 65],
    ['caps at the duration', 280, at, 288, 'playing', now + 60_000, 288],
    ['freezes a paused track', 60, at, 288, 'paused', now + 30_000, 60],
    ['does not extrapolate without positionAt', 60, undefined, 288, 'playing', now + 30_000, 60],
    ['starts at 0 without a position', undefined, undefined, 288, 'playing', now, 0],
    ['extrapolates from 0 without a position but with positionAt', undefined, at, 288, 'playing', now + 7_000, 7],
    ['never goes below 0 (clock behind positionAt)', 2, at, 288, 'playing', now - 10_000, 0],
    ['caps a position beyond the duration', 400, undefined, 288, 'paused', now, 288],
  ] as const)('%s', (_name, position, positionAt, duration, state, time, expected) => {
    expect(progress(position, positionAt, duration, state, time)).toBe(expected)
  })

  it('is null without a duration', () => {
    expect(progress(60, at, undefined, 'playing', now)).toBeNull()
  })
})

describe('formatTime', () => {
  it.each([
    [0, '0:00'],
    [5, '0:05'],
    [65, '1:05'],
    [288, '4:48'],
    [3599, '59:59'],
    [3600, '1:00:00'],
    [3725, '1:02:05'],
    [-4, '0:00'],
  ])('%i s is %s', (seconds, text) => {
    expect(formatTime(seconds)).toBe(text)
  })
})
