import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Region } from './Region.tsx'
import { useRegionWidth } from './regionWidth.ts'

vi.mock('../modules/widgets.ts', () => ({
  resolveWidget: (key: string) => (key === 'probe' ? { Widget: Probe, instanceId: undefined } : undefined),
}))

function Probe() {
  return <span data-testid="probe">{String(useRegionWidth())}</span>
}

type Callback = (entries: { contentRect: { width: number } }[]) => void
let callbacks: Callback[] = []
let disconnects = 0

function stubObserver() {
  callbacks = []
  disconnects = 0
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: Callback) {
        callbacks.push(cb)
      }
      observe() {}
      disconnect() {
        disconnects++
      }
    },
  )
}

const region = () => document.querySelector<HTMLElement>('[data-region="topLeft"]')!

afterEach(() => vi.unstubAllGlobals())

describe('Region width', () => {
  it('sets --region-width and the context from the observed content width and follows resizes', () => {
    stubObserver()
    render(<Region name="topLeft" keys={['probe']} />)
    act(() => callbacks[0]([{ contentRect: { width: 648 } }]))
    expect(region().style.getPropertyValue('--region-width')).toBe('648')
    expect(screen.getByTestId('probe').textContent).toBe('648')
    act(() => callbacks[0]([{ contentRect: { width: 756 } }]))
    expect(region().style.getPropertyValue('--region-width')).toBe('756')
    expect(screen.getByTestId('probe').textContent).toBe('756')
  })

  it('sets no variable before the first measurement', () => {
    stubObserver()
    render(<Region name="topLeft" keys={['probe']} />)
    expect(region().style.getPropertyValue('--region-width')).toBe('')
    expect(screen.getByTestId('probe').textContent).toBe('undefined')
  })

  it('sets no variable without a ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    render(<Region name="topLeft" keys={['probe']} />)
    expect(region().style.getPropertyValue('--region-width')).toBe('')
  })

  it('ignores a zero width: no variable on the first report, the previous value afterwards', () => {
    stubObserver()
    render(<Region name="topLeft" keys={['probe']} />)
    act(() => callbacks[0]([{ contentRect: { width: 0 } }]))
    expect(region().style.getPropertyValue('--region-width')).toBe('')
    act(() => callbacks[0]([{ contentRect: { width: 648 } }]))
    act(() => callbacks[0]([{ contentRect: { width: 0 } }]))
    expect(region().style.getPropertyValue('--region-width')).toBe('648')
  })

  it('disconnects the observer on unmount', () => {
    stubObserver()
    const { unmount } = render(<Region name="topLeft" keys={['probe']} />)
    expect(disconnects).toBe(0)
    unmount()
    expect(disconnects).toBe(1)
  })
})
