import { useQuery } from '@tanstack/react-query'
import {
  dashboardHomeAssistantQueryKey,
  fetchDashboardHomeAssistant,
  type DashboardHomeAssistant,
  type HomeAssistantRoom,
} from './api.ts'
import { hintIcon, roomStatus, rowIcons } from './icons.ts'
import './homeassistant.css'

const NBSP = ' '
const clock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' })
const roomTemperature = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

type Row = { key: string; icon: string; text: string; className?: string }

function dishwasherText(d: NonNullable<DashboardHomeAssistant['dishwasher']>): string {
  if (d.state === 'done') return 'Geschirrspüler fertig'
  let text = d.endsAt ? `Geschirrspüler fertig um ${clock.format(new Date(d.endsAt))}` : 'Geschirrspüler läuft'
  if (d.progress !== undefined) text += ` · ${Math.round(d.progress)}${NBSP}%`
  return text
}

function ovenText(o: NonNullable<DashboardHomeAssistant['oven']>): string {
  if (o.state === 'hot') return 'Backofen noch heiß'
  return o.temperature !== undefined ? `Backofen ${Math.round(o.temperature)}${NBSP}°C` : 'Backofen an'
}

/** The lines above the rooms, in the fixed order: notices, kitchen, doorbell, hot water. */
function rowsOf(data: DashboardHomeAssistant): Row[] {
  const rows: Row[] = data.hints.map((hint, index) => ({
    key: `hint-${index}`,
    icon: hintIcon(hint.type),
    text: hint.text,
    className: `mirror-home__row--level${hint.level}`,
  }))
  if (data.dishwasher) rows.push({ key: 'dishwasher', icon: rowIcons.dishwasher, text: dishwasherText(data.dishwasher) })
  if (data.oven) rows.push({ key: 'oven', icon: rowIcons.oven, text: ovenText(data.oven) })
  if (data.doorbellAt) rows.push({ key: 'doorbell', icon: rowIcons.doorbell, text: `Geklingelt um ${clock.format(new Date(data.doorbellAt))}` })
  if (data.hotWater?.temperature !== undefined) {
    const ready = data.hotWater.ready
    rows.push({
      key: 'hotwater',
      icon: rowIcons.hotWater,
      text: `Warmwasser ${Math.round(data.hotWater.temperature)}${NBSP}°C${ready ? '' : ' · nicht bereit'}`,
      className: ready ? undefined : 'mirror-home__row--notready',
    })
  }
  return rows
}

function Room({ room }: { room: HomeAssistantRoom }) {
  const status = room.status ? roomStatus[room.status] : undefined
  return (
    <li className="mirror-home__room">
      <span className="mirror-home__room-name">{room.name}</span>
      <span className="mirror-home__room-temperature">
        {room.current !== undefined ? `${roomTemperature.format(room.current)}°` : '–'}
        {status && (
          <i
            className={`bi bi-${status.icon} mirror-home__room-status mirror-home__room-status--${room.status}`}
            role="img"
            aria-label={status.label}
            title={status.label}
          />
        )}
      </span>
    </li>
  )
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
        <div className="mirror-error">Die Daten von Home Assistant konnten nicht geladen werden.</div>
      </aside>
    ) : null
  }
  if (!data.configured) return null
  if (data.error) {
    return (
      <aside className="mirror-home" aria-label="Zuhause">
        <div className="mirror-error">{data.error}</div>
      </aside>
    )
  }
  if (!data.updatedAt) return null
  const rows = rowsOf(data)
  if (rows.length === 0 && data.rooms.length === 0) return null
  return (
    <aside className="mirror-home" aria-label="Zuhause">
      {rows.length > 0 && (
        <ul className="mirror-home__rows">
          {rows.map((row) => (
            <li key={row.key} className={`mirror-home__row${row.className ? ` ${row.className}` : ''}`}>
              <span className="mirror-home__symbol">
                <i className={`bi bi-${row.icon}`} aria-hidden="true" />
              </span>
              <span className="mirror-home__text">{row.text}</span>
            </li>
          ))}
        </ul>
      )}
      {data.rooms.length > 0 && (
        <ul className="mirror-home__rooms">
          {data.rooms.map((room, index) => (
            <Room key={`${room.name}-${index}`} room={room} />
          ))}
        </ul>
      )}
    </aside>
  )
}
