/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// jsdom applies no layout, so the scaling rules are read from the stylesheets (vitest drops CSS imports).
const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), 'utf-8')

function declarations(css: string, selector: string) {
  const escaped = selector.replace(/[.\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  expect(match, `rule ${selector} exists`).not.toBeNull()
  return match![1]
}

const widgets = [
  ['.mirror-clock', '../modules/clock/clock.css', 648],
  ['.mirror-calendar', '../modules/calendar/calendar.css', 648],
  ['.mirror-home', '../modules/homeassistant/homeassistant.css', 648],
  ['.mirror-weather', '../modules/weather/weather.css', 756],
  ['.mirror-camera', '../modules/camera/camera.css', 756],
  ['.mirror-bring', '../modules/bring/bring.css', 880],
  ['.mirror-wifi', '../modules/wifi/wifi.css', 560],
] as const

describe('region scaling', () => {
  it.each(widgets)('%s zooms by region width over its reference width', (selector, file, ref) => {
    const body = declarations(read(file), selector)
    expect(body).toContain(`zoom: calc(var(--region-width, ${ref}) / ${ref});`)
  })

  it('lets the shopping list fill its region', () => {
    const body = declarations(read('../modules/bring/bring.css'), '.mirror-bring')
    expect(body).toMatch(/width:\s*100%\s*;/)
    expect(body).not.toContain('62vw')
  })

  it('gives the Zuhause rule of the bottom regions no width of its own', () => {
    const body = declarations(
      read('../modules/homeassistant/homeassistant.css'),
      '.mirror-region--bottomLeft .mirror-home, .mirror-region--bottomRight .mirror-home',
    )
    expect(body).not.toMatch(/(^|[\s;])width:/)
    expect(body).toContain('padding:')
  })

  it('gives the bottom regions a fixed width that adds up to the dashboard', () => {
    const css = read('dashboard.css')
    expect(declarations(css, '.mirror-region--bottomLeft')).toMatch(/width:\s*880px\s*;/)
    expect(declarations(css, '.mirror-region--bottomRight')).toMatch(/width:\s*560px\s*;/)
  })
})
