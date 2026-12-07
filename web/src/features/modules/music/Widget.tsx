import { useEffect, useState, type CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useRegionWidth } from '../../dashboard/regionWidth.ts'
import { dashboardMusicQueryKey, fetchDashboardMusic, type MusicItem } from './api.ts'
import { layout, type TileForm, type TileRect } from './layout.ts'
import { formatTime, progress } from './progress.ts'
import { sourceIcon } from './source.ts'
import './music.css'

const FALLBACK_WIDTH = 720
// Reference size of the design: every measure is given for 720 x 720 and scaled by height / 720.
const REFERENCE = 720
const HEAD = 57
// One playback lies across: the card is as high as the cover (286) plus its padding (2 x 21).
const SINGLE_CARD = 328
const GAP = 32
// Two playbacks stand side by side: below the square cover the text block and time bar need this much (incl. padding).
const PAIR_TEXT = 261
const DEFAULT_REFRESH_MS = 30_000

const clock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' })

/** Playing, with a duration and a track: the only tiles whose time moves on its own. */
const ticks = (item: MusicItem) => item.state === 'playing' && item.kind === 'track' && item.duration !== undefined

function Cover({ url, onError }: { url: string | undefined; onError: () => void }) {
  return (
    <div className="mirror-music__cover">
      {url ? (
        <img src={url} alt="" onError={onError} />
      ) : (
        <div className="mirror-music__placeholder">
          <i className="bi bi-music-note-beamed" aria-hidden="true" />
        </div>
      )}
    </div>
  )
}

/** Four moving bars while playing, a pause symbol otherwise. */
function Indicator({ state }: { state: MusicItem['state'] }) {
  if (state === 'paused') return <i className="bi bi-pause-fill mirror-music__state" aria-hidden="true" />
  return (
    <span className="mirror-music__eq mirror-music__state" aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </span>
  )
}

/** Indicator, rooms and (wide forms) the source as text; narrow forms only show the source symbol. */
function Meta({ item, form }: { item: MusicItem; form: TileForm }) {
  const icon = sourceIcon(item.source)
  const withText = (form === 'gross' || form === 'breit') && !!item.source
  const rooms = item.rooms.join(' · ')
  return (
    <p className="mirror-music__meta">
      <Indicator state={item.state} />
      {rooms && <span className="mirror-music__rooms">{rooms}</span>}
      {withText ? (
        <span className="mirror-music__source">
          {rooms && ' · '}
          {icon && <i className={`bi bi-${icon}`} aria-hidden="true" />}
          {item.source}
        </span>
      ) : (
        icon && <i className={`bi bi-${icon} mirror-music__source-icon`} aria-hidden="true" />
      )}
    </p>
  )
}

function artistOf(item: MusicItem, withSource: boolean): string | undefined {
  if (item.artist) return item.artist
  // The wide forms already name the source in the meta line.
  if (item.kind === 'live') return item.source && !withSource ? `Radio · ${item.source}` : 'Radio'
  return undefined
}

function Text({ item, form }: { item: MusicItem; form: TileForm }) {
  const artist = artistOf(item, form === 'gross' || form === 'breit')
  const album = form !== 'klein' && item.kind !== 'live' ? item.album : undefined
  return (
    <>
      <h3 className="mirror-music__title">{item.title || 'Unbekannter Titel'}</h3>
      {artist && <p className="mirror-music__artist">{artist}</p>}
      {album && <p className="mirror-music__album">{album}</p>}
    </>
  )
}

function Foot({ item, now }: { item: MusicItem; now: number }) {
  if (item.kind === 'live') {
    return (
      <div className="mirror-music__live">
        <span className="mirror-music__dot" aria-hidden="true" />
        <span className="mirror-music__live-label">LIVE</span>
        {item.since && <span className="mirror-music__since">{`seit ${clock.format(new Date(item.since))}`}</span>}
      </div>
    )
  }
  const seconds = progress(item.position, item.positionAt, item.duration, item.state, now)
  if (seconds === null || item.duration === undefined) return null
  const share = item.duration > 0 ? Math.round((seconds / item.duration) * 1_000_000) / 10_000 : 0
  return (
    <div className="mirror-music__progress">
      <div className="mirror-music__bar">
        <div className="mirror-music__fill" style={{ width: `${share}%` }} />
      </div>
      <div className="mirror-music__times">
        <span className="mirror-music__elapsed">{formatTime(seconds)}</span>
        <span className="mirror-music__remaining">{`−${formatTime(item.duration - seconds)}`}</span>
      </div>
    </div>
  )
}

function Tile({ item, rect, now }: { item: MusicItem; rect: TileRect; now: number }) {
  const form: TileForm = rect.form
  const [failed, setFailed] = useState(false)
  const url =
    item.hasCover && item.coverId && !failed ? `/api/v1/dashboard/music/cover/${encodeURIComponent(item.coverId)}` : undefined
  const style: CSSProperties = { left: rect.x, top: rect.y, width: rect.w, height: rect.h }
  const cover = <Cover url={url} onError={() => setFailed(true)} />
  const meta = <Meta item={item} form={form} />
  const text = <Text item={item} form={form} />
  const foot = <Foot item={item} now={now} />
  let body
  if (form === 'gross') {
    body = (
      <>
        {cover}
        <div className="mirror-music__column">
          {meta}
          {text}
          {foot}
        </div>
      </>
    )
  } else if (form === 'hoch') {
    body = (
      <>
        <div className="mirror-music__cover-box" style={{ width: `calc(${rect.w}px - 34 * var(--u))` }}>
          {cover}
        </div>
        {meta}
        {text}
        {foot}
      </>
    )
  } else if (form === 'breit') {
    body = (
      <>
        <div className="mirror-music__cover-box" style={{ width: `min(calc(${rect.h}px - 34 * var(--u)), calc(286 * var(--u)))` }}>
          {cover}
        </div>
        <div className="mirror-music__column">
          {meta}
          {text}
          {foot}
        </div>
      </>
    )
  } else {
    body = (
      <>
        <div className="mirror-music__top">
          {cover}
          {meta}
        </div>
        {text}
        {foot}
      </>
    )
  }
  const classes = ['mirror-music__tile', `mirror-music__tile--${form}`]
  if (!url) classes.push('mirror-music__tile--plain')
  if (item.state === 'paused') classes.push('mirror-music__tile--paused')
  return (
    <article className={classes.join(' ')} data-form={form} data-state={item.state} style={style}>
      {url && (
        <>
          <div className="mirror-music__backdrop" style={{ backgroundImage: `url("${url}")` }} />
          <div className="mirror-music__shade" />
        </>
      )}
      {body}
    </article>
  )
}

function Title() {
  return <h2 className="mirror-music__heading">Musik</h2>
}

export function MusicWidget() {
  const regionWidth = useRegionWidth()
  const query = useQuery({
    queryKey: dashboardMusicQueryKey,
    queryFn: fetchDashboardMusic,
    // The server's polling pace of the last answer, the default until the first one.
    refetchInterval: (q) => (q.state.data ? q.state.data.refreshSeconds * 1000 : DEFAULT_REFRESH_MS),
  })
  const data = query.data
  const [now, setNow] = useState(() => Date.now())
  const running = data?.items.some(ticks) ?? false
  useEffect(() => {
    if (!running) return
    // The clock may be old by now (nothing ticked before): catch up at once, then every second.
    const first = setTimeout(() => setNow(Date.now()), 0)
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  }, [running])

  const width = regionWidth ?? FALLBACK_WIDTH
  const maxHeight = data?.maxHeight ?? REFERENCE
  const squareHeight = Math.min(width, maxHeight)
  const scale = squareHeight / REFERENCE
  const single = data?.items.length === 1
  let height = squareHeight
  if (single) height = (HEAD + SINGLE_CARD) * scale
  else if (data?.items.length === 2) {
    // Cover (card width minus padding) plus the text block: as high as the content needs, never above the square.
    const cardWidth = (width - GAP * scale) / 2
    height = Math.min(squareHeight, HEAD * scale + (cardWidth - 34 * scale) + PAIR_TEXT * scale)
  }
  const rootStyle = { height, '--s': String(scale), '--u': `${scale}px` } as CSSProperties

  if (!data) {
    // Still loading shows nothing; a failed request says so where the module would be.
    return query.isError ? (
      <section className="mirror-music mirror-music--message" aria-label="Musik">
        <Title />
        <div className="mirror-error">Die Musikdaten konnten nicht geladen werden.</div>
      </section>
    ) : null
  }
  if (data.error) {
    return (
      <section className="mirror-music mirror-music--message" aria-label="Musik">
        <Title />
        <div className="mirror-error">{data.error}</div>
      </section>
    )
  }
  if (data.items.length === 0) return null
  const area = height - HEAD * scale
  const rects = layout(data.items.length, width, area, GAP * scale)
  return (
    <section className="mirror-music" aria-label="Musik" style={rootStyle}>
      <Title />
      <div className="mirror-music__tiles" style={{ height: area }}>
        {rects.map((rect, index) => (
          <Tile key={data.items[index].coverId ?? `${index}-${data.items[index].title}`} item={data.items[index]} rect={rect} now={now} />
        ))}
      </div>
    </section>
  )
}
