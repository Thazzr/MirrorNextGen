import { useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  dashboardHomeAssistantQueryKey,
  fetchDashboardHomeAssistant,
  type DashboardHomeAssistant,
  type HomeAssistantRoom,
} from './api.ts'
import { hintIcon, rowIcons } from './icons.ts'
import { roomBadge } from './roomBadge.ts'
import './homeassistant.css'

const NBSP = ' '
const clock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' })
const roomTemperature = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const targetTemperature = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 })

type Row = { key: string; icon: string; name?: string; value?: string; text?: string; className?: string }

function dishwasherValue(d: NonNullable<DashboardHomeAssistant['dishwasher']>): string {
  if (d.state === 'done') return 'fertig'
  let text = d.endsAt ? `fertig um ${clock.format(new Date(d.endsAt))}` : 'läuft'
  if (d.progress !== undefined) text += ` · ${Math.round(d.progress)}${NBSP}%`
  return text
}

function ovenValue(o: NonNullable<DashboardHomeAssistant['oven']>): string {
  if (o.state === 'hot') return 'noch heiß'
  return o.temperature !== undefined ? `${Math.round(o.temperature)}${NBSP}°C` : 'an'
}

/** The lines above the rooms, in the fixed order: notices, kitchen, doorbell. */
function rowsOf(data: DashboardHomeAssistant): Row[] {
  // Notices have no value: their text spans name and value.
  const rows: Row[] = data.hints.map((hint, index) => ({
    key: `hint-${index}`,
    icon: hintIcon(hint.type),
    text: hint.text,
    className: `mirror-home__row--level${hint.level}`,
  }))
  if (data.dishwasher) rows.push({ key: 'dishwasher', icon: rowIcons.dishwasher, name: 'Geschirrspüler', value: dishwasherValue(data.dishwasher) })
  if (data.oven) rows.push({ key: 'oven', icon: rowIcons.oven, name: 'Backofen', value: ovenValue(data.oven) })
  if (data.doorbellAt) rows.push({ key: 'doorbell', icon: rowIcons.doorbell, name: 'Geklingelt', value: `um ${clock.format(new Date(data.doorbellAt))}` })
  return rows
}

function Room({ room }: { room: HomeAssistantRoom }) {
  const badge = roomBadge(room)
  const dim = badge?.dim ? ' mirror-home__room-temperature--dim' : ''
  return (
    <li className="mirror-home__room">
      <span className="mirror-home__room-name">{room.name}</span>
      <span className={`mirror-home__room-temperature${dim}`}>
        <strong>{room.current !== undefined ? `${roomTemperature.format(room.current)}°` : '–'}</strong>
        {room.target !== undefined && <small>{`/ ${targetTemperature.format(room.target)}°`}</small>}
        {badge?.icon && (
          <i
            className={`bi bi-${badge.icon} mirror-home__room-status${badge.alert ? ' mirror-home__room-status--alert' : ''}`}
            role="img"
            aria-label={badge.label}
            title={badge.label}
          />
        )}
      </span>
      {badge?.text && <span className="mirror-home__room-note">{badge.text}</span>}
    </li>
  )
}

// Inner area of the tank symbol that the fill may use.
const TANK_FILL_HEIGHT = 56

function HotWater({ hotWater }: { hotWater: NonNullable<DashboardHomeAssistant['hotWater']> }) {
  const clipId = useId()
  const height = TANK_FILL_HEIGHT * Math.min(1, Math.max(0, hotWater.level ?? 0))
  return (
    <div className="mirror-home__hotwater">
      <svg width="36" height="64" viewBox="0 0 36 64" aria-hidden="true" style={{ flex: 'none' }}>
        <defs>
          <clipPath id={clipId}>
            <rect x="4" y="4" width="28" height="56" rx="10" />
          </clipPath>
        </defs>
        <rect x="1.5" y="1.5" width="33" height="61" rx="13" fill="none" stroke="#9e9e9e" strokeWidth="2" />
        <rect
          className={`mirror-home__hotwater-level${hotWater.ready ? '' : ' mirror-home__hotwater-level--warn'}`}
          x="4"
          width="28"
          y={4 + TANK_FILL_HEIGHT - height}
          height={height}
          clipPath={`url(#${clipId})`}
        />
      </svg>
      <span className="mirror-home__hotwater-temperature">{`${Math.round(hotWater.temperature as number)}°`}</span>
      <span className="mirror-home__hotwater-stack">
        <span className="mirror-home__hotwater-name">Warmwasser</span>
        <span className={`mirror-home__hotwater-state${hotWater.ready ? '' : ' mirror-home__hotwater-state--warn'}`}>{hotWater.ready ? 'bereit' : 'nicht bereit'}</span>
      </span>
    </div>
  )
}

function Title() {
  return <h2 className="mirror-home__title">Zuhause</h2>
}

export function HomeAssistantWidget() {
  const query = useQuery({
    queryKey: dashboardHomeAssistantQueryKey,
    queryFn: fetchDashboardHomeAssistant,
    refetchInterval: 15_000,
  })
  const data = query.data
  if (!data) {
    // Still loading shows nothing; a failed request says so where the module would be.
    return query.isError ? (
      <aside className="mirror-home" aria-label="Zuhause">
        <Title />
        <div className="mirror-error">Die Daten von Home Assistant konnten nicht geladen werden.</div>
      </aside>
    ) : null
  }
  if (!data.configured) return null
  if (data.error) {
    return (
      <aside className="mirror-home" aria-label="Zuhause">
        <Title />
        <div className="mirror-error">{data.error}</div>
      </aside>
    )
  }
  if (!data.updatedAt) return null
  const rows = rowsOf(data)
  // Even columns: four rooms as 2 x 2, otherwise three across.
  const columns = data.rooms.length === 4 ? 2 : 3
  const hotWater = data.hotWater?.temperature !== undefined ? data.hotWater : undefined
  if (rows.length === 0 && data.rooms.length === 0 && !hotWater) return null
  return (
    <aside className="mirror-home" aria-label="Zuhause">
      <Title />
      {rows.length > 0 && (
        <ul className="mirror-home__rows">
          {rows.map((row) => (
            <li key={row.key} className={`mirror-home__row${row.className ? ` ${row.className}` : ''}`}>
              <span className="mirror-home__symbol">
                <i className={`bi bi-${row.icon}`} aria-hidden="true" />
              </span>
              {row.text !== undefined ? (
                <span className="mirror-home__text mirror-home__text--wide">{row.text}</span>
              ) : (
                <>
                  <span className="mirror-home__name">{row.name}</span>
                  <span className="mirror-home__value">{row.value}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.rooms.length > 0 && data.heating?.presence === 'away' && (
        <p className="mirror-home__setback">Abgesenkt – niemand zuhause</p>
      )}
      {data.rooms.length > 0 && (
        <ul
          className="mirror-home__rooms"
          data-columns={columns}
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {data.rooms.map((room, index) => (
            <Room key={`${room.name}-${index}`} room={room} />
          ))}
        </ul>
      )}
      {hotWater && <HotWater hotWater={hotWater} />}
    </aside>
  )
}
