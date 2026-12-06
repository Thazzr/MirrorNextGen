export type TileForm = 'gross' | 'hoch' | 'breit' | 'klein'
export type TileRect = { x: number; y: number; w: number; h: number; form: TileForm }

/** Rectangles for `count` playbacks on a tile area of `width` x `height` (the area below the heading). */
export function layout(count: number, width: number, height: number, gap: number): TileRect[] {
  if (count <= 0) return []
  const W = width
  const H = height
  if (count === 1) return [{ x: 0, y: 0, w: W, h: H, form: 'gross' }]
  const hw = (W - gap) / 2
  if (count === 2) {
    return [
      { x: 0, y: 0, w: hw, h: H, form: 'hoch' },
      { x: hw + gap, y: 0, w: hw, h: H, form: 'hoch' },
    ]
  }
  const hh = (H - gap) / 2
  if (count === 3) {
    return [
      { x: 0, y: 0, w: W, h: hh, form: 'breit' },
      { x: 0, y: hh + gap, w: hw, h: hh, form: 'klein' },
      { x: hw + gap, y: hh + gap, w: hw, h: hh, form: 'klein' },
    ]
  }
  // Four or more: the server delivers at most four, so the rest is cut off here as well.
  return [
    { x: 0, y: 0, w: hw, h: hh, form: 'klein' },
    { x: hw + gap, y: 0, w: hw, h: hh, form: 'klein' },
    { x: 0, y: hh + gap, w: hw, h: hh, form: 'klein' },
    { x: hw + gap, y: hh + gap, w: hw, h: hh, form: 'klein' },
  ]
}
