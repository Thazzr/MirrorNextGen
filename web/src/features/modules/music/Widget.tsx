import { useEffect, useState, type CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useRegionWidth } from '../../dashboard/regionWidth.ts'
import { dashboardMusicQueryKey, fetchDashboardMusic, type MusicItem } from './api.ts'
import { layout, type TileForm, type TileRect } from './layout.ts'
import { formatTime, progress } from './progress.ts'
import './music.css'

const FALLBACK_WIDTH = 720
// Reference size of the design: every measure is given for 720 x 720 and scaled by height / 720.
const REFERENCE = 720
const HEAD = 57
// One playback lies across: the tile area is only as high as the cover.
const SINGLE_COVER = 340
const GAP = 32
const DEFAULT_REFRESH_MS = 30_000

const clock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' })

/** Playing, with a duration and a track: the only tiles whose time moves on its own. */
const ticks = (item: MusicItem) => item.state === 'playing' && item.kind === 'track' && item.duration !== undefined

function Cover({ item }: { item: MusicItem }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="mirror-music__cover">
      {item.hasCover && item.coverId && !failed ? (
        <img
          src={`/api/v1/dashboard/music/cover/${encodeURIComponent(item.coverId)}`}
          alt=""
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="mirror-music__placeholder">
          <i className="bi bi-music-note-beamed" aria-hidden="true" />
        </div>
      )}
    </div>
  )
}

function Rooms({ rooms }: { rooms: string[] }) {
  if (rooms.length === 0) return null
  return (
    <p className="mirror-music__rooms">
      <i className="bi bi-volume-up" aria-hidden="true" />
      <span>{rooms.join(' · ')}</span>
    </p>
  )
}

function artistOf(item: MusicItem): string | undefined {
  if (item.artist) return item.artist
  if (item.kind === 'live') return item.source ? `Radio · ${item.source}` : 'Radio'
  return undefined
}

function Text({ item }: { item: MusicItem }) {
  const artist = artistOf(item)
  return (
    <>
      <h3 className="mirror-music__title">{item.title || 'Unbekannter Titel'}</h3>
      {artist && <p className="mirror-music__artist">{artist}</p>}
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
        <div className="mirror-music__knob" style={{ left: `${share}%` }} />
      </div>
      <div className="mirror-music__times">
        <span className="mirror-music__elapsed">{formatTime(seconds)}</span>
        <span className="mirror-music__total">{formatTime(item.duration)}</span>
      </div>
    </div>
  )
}

function Tile({ item, rect, now }: { item: MusicItem; rect: TileRect; now: number }) {
  const form: TileForm = rect.form
  const style: CSSProperties = { left: rect.x, top: rect.y, width: rect.w, height: rect.h }
  const cover = <Cover item={item} />
  let body
  if (form === 'gross') {
    body = (
      <>
        {cover}
        <div className="mirror-music__column">
          <Rooms rooms={item.rooms} />
          <Text item={item} />
          <Foot item={item} now={now} />
        </div>
      </>
    )
  } else if (form === 'hoch') {
    body = (
      <>
        <div className="mirror-music__cover-box" style={{ width: `min(${rect.w}px, calc(344 * var(--u)))` }}>
          {cover}
        </div>
        <Rooms rooms={item.rooms} />
        <Text item={item} />
        <Foot item={item} now={now} />
      </>
    )
  } else if (form === 'breit') {
    body = (
      <>
        <div className="mirror-music__cover-box" style={{ width: `min(${rect.h}px, calc(304 * var(--u)))` }}>
          {cover}
        </div>
        <div className="mirror-music__column">
          <Rooms rooms={item.rooms} />
          <Text item={item} />
          <Foot item={item} now={now} />
        </div>
      </>
    )
  } else {
    body = (
      <>
        <div className="mirror-music__top">
          {cover}
          <Rooms rooms={item.rooms} />
        </div>
        <Text item={item} />
        <Foot item={item} now={now} />
      </>
    )
  }
  return (
    <article
      className={`mirror-music__tile mirror-music__tile--${form}${item.state === 'paused' ? ' mirror-music__tile--paused' : ''}`}
      data-form={form}
      data-state={item.state}
      style={style}
    >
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
  const height = single ? (HEAD + SINGLE_COVER) * scale : squareHeight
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
