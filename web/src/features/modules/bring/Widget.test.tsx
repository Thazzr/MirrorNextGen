import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { json, mockApi, problem } from '../../../test/mockApi.ts'
import { layoutOf } from '../../../test/dashboardFixtures.ts'
import { renderWithProviders } from '../../../test/renderWithProviders.tsx'

type Item = { name: string; specification?: string; iconUrl: string; letterIconUrl?: string }

const item = (name: string, extra: Partial<Item> = {}): Item => ({ name, iconUrl: `https://web.getbring.com/assets/images/items/${name.toLowerCase()}.png`, ...extra })
const names = (n: number) => Array.from({ length: n }, (_, i) => item(`Artikel${i + 1}`))

function setup(bring: unknown | Response) {
  return mockApi({
    'GET /api/v1/kiosk/state': () => json({ rotation: 0, output: '', testPattern: false }),
    'GET /api/v1/dashboard/layout': () => json(layoutOf({ bottomLeft: ['bring'] })),
    'GET /api/v1/dashboard/bring': () => (bring instanceof Response ? bring.clone() : json(bring)),
  })
}

const state = (items: Item[], extra: object = {}) => ({ configured: true, stale: false, items, ...extra })

async function settled(api: ReturnType<typeof setup>) {
  await vi.waitFor(() => expect(api.callsTo('GET /api/v1/dashboard/bring')).toHaveLength(1))
  await new Promise((r) => setTimeout(r, 20))
}

describe('bring widget', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('puts 13 items into rows of 6, 6 and 1, with the first row at the bottom (column-reverse)', async () => {
    setup(state(names(13)))
    const { container } = renderWithProviders('/')
    await screen.findByText('Artikel1')
    const rows = [...container.querySelectorAll('.mirror-bring__list')]
    expect(rows.map((r) => within(r as HTMLElement).getAllByRole('listitem').length)).toEqual([6, 6, 1])
    // DOM order is item order; the bottom-up stacking is the CSS of the rows wrapper.
    expect(within(rows[0] as HTMLElement).getAllByRole('listitem')[0]).toHaveTextContent('Artikel1')
    expect(within(rows[2] as HTMLElement).getByRole('listitem')).toHaveTextContent('Artikel13')
    expect(container.querySelector('.mirror-bring__rows')).toBeInTheDocument()
  })

  it('shows at most 18 items, even when the server delivers more', async () => {
    setup(state(names(25)))
    const { container } = renderWithProviders('/')
    await screen.findByText('Artikel1')
    expect(container.querySelectorAll('.mirror-bring__item')).toHaveLength(18)
    expect(container.querySelectorAll('.mirror-bring__list')).toHaveLength(3)
    expect(screen.getByText('Artikel18')).toBeInTheDocument()
    expect(screen.queryByText('Artikel19')).not.toBeInTheDocument()
  })

  it('shows name, specification and the picture of the item', async () => {
    setup(state([item('Milch', { specification: '2 Liter' }), item('Brot')]))
    const { container } = renderWithProviders('/')
    const milk = (await screen.findByText('Milch')).closest('li') as HTMLElement
    expect(within(milk).getByText('2 Liter')).toBeInTheDocument()
    expect(milk.querySelector('img')).toHaveAttribute('src', 'https://web.getbring.com/assets/images/items/milch.png')
    const bread = screen.getByText('Brot').closest('li') as HTMLElement
    expect(bread.querySelector('.mirror-bring__specification')).toBeNull()
    expect(container.querySelectorAll('img')).toHaveLength(2)
  })

  it('falls back to the first letter, upper-cased, when the picture fails', async () => {
    setup(state([item('ätherisches Öl')]))
    const { container } = renderWithProviders('/')
    const img = await waitFor(() => {
      const el = container.querySelector('img')
      expect(el).not.toBeNull()
      return el as HTMLImageElement
    })
    fireEvent.error(img)
    await waitFor(() => expect(container.querySelector('img')).toBeNull())
    expect(container.querySelector('.mirror-bring__fallback')).toHaveTextContent('Ä')
  })

  const letterUrl = (l: string) => `https://web.getbring.com/assets/images/items/${l}.png`
  const imgOf = (container: HTMLElement) =>
    waitFor(() => {
      const el = container.querySelector('img')
      expect(el).not.toBeNull()
      return el as HTMLImageElement
    })

  it('shows Bring!\'s letter picture when the item has no picture of its own', async () => {
    setup(state([{ name: 'Kakskjdks', iconUrl: '', letterIconUrl: letterUrl('k') }]))
    const { container } = renderWithProviders('/')
    const img = await imgOf(container)
    expect(img).toHaveAttribute('src', letterUrl('k'))
    expect(img).toHaveClass('mirror-bring__icon')
    expect(container.querySelector('.mirror-bring__fallback')).toBeNull()
  })

  it('goes from the item picture to the letter picture to the plain character as pictures fail', async () => {
    setup(state([{ name: 'Kakskjdks', iconUrl: 'https://example.test/own.png', letterIconUrl: letterUrl('k') }]))
    const { container } = renderWithProviders('/')
    const first = await imgOf(container)
    expect(first).toHaveAttribute('src', 'https://example.test/own.png')
    fireEvent.error(first)
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', letterUrl('k')))
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    await waitFor(() => expect(container.querySelector('img')).toBeNull())
    expect(container.querySelector('.mirror-bring__fallback')).toHaveTextContent('K')
  })

  it('shows the plain character right away without a letter picture', async () => {
    setup(state([{ name: 'Kakskjdks', iconUrl: '' }]))
    const { container } = renderWithProviders('/')
    await screen.findByText('Kakskjdks')
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.mirror-bring__fallback')).toHaveTextContent('K')
  })

  it('keeps an emoji-only name as the emoji', async () => {
    setup(state([{ name: '🥛', iconUrl: '' }]))
    const { container } = renderWithProviders('/')
    await waitFor(() => expect(container.querySelector('.mirror-bring__emoji')).toHaveTextContent('🥛'))
    expect(container.querySelector('img')).toBeNull()
  })

  it('shows an emoji-only name as the emoji, also without a picture address', async () => {
    setup(state([{ name: '🥛', iconUrl: '' }, { name: '🥛 Milch', iconUrl: '' }]))
    const { container } = renderWithProviders('/')
    await screen.findByText('🥛 Milch')
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.mirror-bring__emoji')).toHaveTextContent('🥛')
    // A name with more than the emoji is a normal name: its first character is the fallback.
    expect(container.querySelectorAll('.mirror-bring__emoji')).toHaveLength(1)
    expect(container.querySelectorAll('.mirror-bring__fallback')).toHaveLength(1)
  })

  it('shows an emoji-only name once, as the symbol, without a name below', async () => {
    setup(state([{ name: '🥛', iconUrl: '' }]))
    const { container } = renderWithProviders('/')
    await waitFor(() => expect(container.querySelector('.mirror-bring__emoji')).not.toBeNull())
    expect(container.querySelectorAll('.mirror-bring__item')).toHaveLength(1)
    expect(screen.getAllByText('🥛')).toHaveLength(1)
    expect(container.querySelector('.mirror-bring__name')).toBeNull()
  })

  it('keeps the specification of an emoji-only name', async () => {
    setup(state([{ name: '🥛', iconUrl: '', specification: '2 Liter' }]))
    const { container } = renderWithProviders('/')
    await screen.findByText('2 Liter')
    expect(container.querySelector('.mirror-bring__name')).toBeNull()
  })

  it('shows the emoji as the symbol, without a name, when its picture fails to load', async () => {
    setup(state([{ name: '🥛', iconUrl: 'https://example.test/milk.png' }]))
    const { container } = renderWithProviders('/')
    const img = await waitFor(() => {
      const found = container.querySelector('img')
      expect(found).not.toBeNull()
      return found!
    })
    fireEvent.error(img)
    await waitFor(() => expect(container.querySelector('.mirror-bring__emoji')).toHaveTextContent('🥛'))
    expect(screen.getAllByText('🥛')).toHaveLength(1)
    expect(container.querySelector('.mirror-bring__name')).toBeNull()
  })

  it('shows picture plus the emoji as name when the picture loads', async () => {
    setup(state([{ name: '🥛', iconUrl: 'https://example.test/milk.png' }]))
    const { container } = renderWithProviders('/')
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull())
    expect(container.querySelector('.mirror-bring__name')).toHaveTextContent('🥛')
    expect(container.querySelector('.mirror-bring__emoji')).toBeNull()
  })

  it('fits a name whose word is wider than the tile and leaves a short one alone', async () => {
    const realComputed = window.getComputedStyle.bind(window)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('mirror-bring__name')) return 0
      const size = parseFloat(this.style.fontSize) || 16
      return Math.max(...(this.textContent ?? '').split(' ').map((w) => w.length)) * size * 0.5
    })
    // Only the name gets the stub; everything else keeps the real computed style.
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el instanceof HTMLElement && el.classList.contains('mirror-bring__name')
        ? ({ fontSize: '16px', lineHeight: '19.2px' } as CSSStyleDeclaration)
        : realComputed(el, pseudo),
    )
    try {
      setup(state([item('Fünfzehnzeichen'), item('Ei')]))
      renderWithProviders('/')
      const long = await screen.findByText('Fünfzehnzeichen')
      const short = await screen.findByText('Ei')
      expect(parseFloat(long.style.fontSize)).toBeLessThan(16)
      expect(short.style.fontSize).toBe('')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('renders nothing when not configured', async () => {
    const api = setup({ configured: false, stale: false, items: [] })
    renderWithProviders('/')
    await settled(api)
    expect(document.querySelector('.mirror-bring')).toBeNull()
    expect(screen.queryByRole('complementary', { name: 'Einkaufsliste' })).not.toBeInTheDocument()
  })

  it('renders nothing for an empty list', async () => {
    const api = setup(state([]))
    renderWithProviders('/')
    await settled(api)
    expect(document.querySelector('.mirror-bring')).toBeNull()
  })

  it('shows the error text of the body in place of the list', async () => {
    setup(state([], { error: 'Anmeldung bei Bring! fehlgeschlagen.' }))
    const { container } = renderWithProviders('/')
    const message = await screen.findByText('Anmeldung bei Bring! fehlgeschlagen.')
    expect(message).toHaveClass('mirror-error')
    expect(container.querySelector('.mirror-bring__item')).toBeNull()
  })

  it('shows an error text when the request itself fails', async () => {
    setup(problem(500, 'Kaputt'))
    renderWithProviders('/')
    expect(await screen.findByText('Die Bring!-Liste konnte nicht geladen werden.')).toHaveClass('mirror-error')
  })

  it('keeps showing stale items', async () => {
    setup(state([item('Milch')], { stale: true }))
    renderWithProviders('/')
    expect(await screen.findByText('Milch')).toBeInTheDocument()
  })
})
