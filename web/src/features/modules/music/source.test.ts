import { describe, expect, it } from 'vitest'
import { sourceIcon } from './source.ts'

describe('sourceIcon', () => {
  it.each([
    ['Spotify', 'spotify'],
    ['SPOTIFY Connect', 'spotify'],
    ['Apple Music', 'apple'],
    ['Apple', 'apple'],
    ['YouTube Music', 'youtube'],
    ['Radio', 'broadcast'],
    ['TuneIn', 'broadcast'],
    ['Internetradio', 'broadcast'],
    ['Plattenspieler', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('maps %s to %s', (source, icon) => {
    expect(sourceIcon(source)).toBe(icon)
  })
})
