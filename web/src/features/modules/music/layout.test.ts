import { describe, expect, it } from 'vitest'
import { layout } from './layout.ts'

const close = (rects: ReturnType<typeof layout>) => rects.map((r) => ({ ...r }))

describe('layout', () => {
  it('gives one playback the whole area', () => {
    expect(layout(1, 720, 663, 32)).toEqual([{ x: 0, y: 0, w: 720, h: 663, form: 'gross' }])
  })

  it('splits two playbacks into two tall tiles', () => {
    expect(layout(2, 720, 663, 32)).toEqual([
      { x: 0, y: 0, w: 344, h: 663, form: 'hoch' },
      { x: 376, y: 0, w: 344, h: 663, form: 'hoch' },
    ])
  })

  it('puts the first of three on the wide tile above two small ones', () => {
    expect(layout(3, 720, 663, 32)).toEqual([
      { x: 0, y: 0, w: 720, h: 315.5, form: 'breit' },
      { x: 0, y: 347.5, w: 344, h: 315.5, form: 'klein' },
      { x: 376, y: 347.5, w: 344, h: 315.5, form: 'klein' },
    ])
  })

  it('lays four out as 2 x 2, left to right, top to bottom', () => {
    expect(layout(4, 720, 663, 32)).toEqual([
      { x: 0, y: 0, w: 344, h: 315.5, form: 'klein' },
      { x: 376, y: 0, w: 344, h: 315.5, form: 'klein' },
      { x: 0, y: 347.5, w: 344, h: 315.5, form: 'klein' },
      { x: 376, y: 347.5, w: 344, h: 315.5, form: 'klein' },
    ])
  })

  it('uses the width of the top right region (756 x 663)', () => {
    expect(layout(2, 756, 663, 32)).toEqual([
      { x: 0, y: 0, w: 362, h: 663, form: 'hoch' },
      { x: 394, y: 0, w: 362, h: 663, form: 'hoch' },
    ])
    expect(layout(1, 756, 663, 32)[0]).toMatchObject({ w: 756, h: 663 })
  })

  it('scales the gap for other sizes (600 x 900, gap 32 * 600/720)', () => {
    const gap = 32 * (600 / 720)
    const three = layout(3, 600, 900, gap)
    expect(three.map((r) => r.form)).toEqual(['breit', 'klein', 'klein'])
    expect(three[0]).toMatchObject({ x: 0, y: 0, w: 600 })
    expect(three[0].h).toBeCloseTo((900 - gap) / 2)
    expect(three[1].y).toBeCloseTo((900 - gap) / 2 + gap)
    expect(three[2].x).toBeCloseTo((600 - gap) / 2 + gap)
    expect(three[1].w).toBeCloseTo((600 - gap) / 2)
  })

  it('gives nothing for zero and four rectangles for more than four', () => {
    expect(layout(0, 720, 663, 32)).toEqual([])
    expect(close(layout(5, 720, 663, 32))).toEqual(close(layout(4, 720, 663, 32)))
    expect(layout(5, 720, 663, 32)).toHaveLength(4)
  })
})
