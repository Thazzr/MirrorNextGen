import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useElementWidth } from './useElementWidth.ts'

function Probe() {
  const [ref, width] = useElementWidth<HTMLDivElement>(100)
  return (
    <div ref={ref} data-testid="box">
      {width}
    </div>
  )
}

afterEach(() => vi.restoreAllMocks())

it('measures the first width from clientWidth, not from the zoomed bounding box', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(648)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 756 } as DOMRect)
  render(<Probe />)
  expect(screen.getByTestId('box').textContent).toBe('648')
})

it('ignores a zero width reported by the observer', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(648)
  let report: ((entries: { contentRect: { width: number } }[]) => void) | undefined
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: typeof report) {
        report = cb
      }
      observe() {}
      disconnect() {}
    },
  )
  render(<Probe />)
  act(() => report?.([{ contentRect: { width: 700 } }]))
  expect(screen.getByTestId('box').textContent).toBe('700')
  act(() => report?.([{ contentRect: { width: 0 } }]))
  expect(screen.getByTestId('box').textContent).toBe('700')
  vi.unstubAllGlobals()
})
