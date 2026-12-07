import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  dashboardHomeAssistantQueryKey,
  fetchDashboardHomeAssistant,
  type DashboardHomeAssistant,
  type HomeAssistantRoom,
} from './api.ts'
import { deviceIcons, hintIcon } from './icons.ts'
import { roomBadge, roomNote } from './roomBadge.ts'
import './homeassistant.css'

const NBSP = ' '
const clock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' })
const roomTemperature = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

// Ring geometry in CSS pixels at the reference width.
const RING_SIZE = 66
const RING_STROKE = 6
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

/** A progress ring with an icon in the middle; without a share it shows only the track. */
function Ring({ icon, share, color }: { icon: string; share?: number; color?: string }) {
  const arc = share !== undefined ? Math.min(1, Math.max(0, share)) : 0
  const middle = RING_SIZE / 2
  return (
    <span className="mirror-home__ring" aria-hidden="true">
      <svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}>
        <circle className="mirror-home__ring-track" cx={middle} cy={middle} r={RING_RADIUS} strokeWidth={RING_STROKE} />
        {arc > 0 && (
          <circle
            className="mirror-home__ring-arc"
            cx={middle}
            cy={middle}
            r={RING_RADIUS}
            strokeWidth={RING_STROKE}
            stroke={color ?? '#fff'}
            strokeDasharray={`${RING_LENGTH * arc} ${RING_LENGTH}`}
            transform={`rotate(-90 ${middle} ${middle})`}
            data-share={arc}
          />
        )}
      </svg>
      <i className={`bi bi-${icon}`} />
    </span>
  )
}

type Device = {
  key: string
  icon: string
  name: string
  /** Main value; `lead` is a small word before it, `trail` after it. */
  value: string
  lead?: string
  trail?: string
  trailClass?: string
  share?: number
  color?: string
}

function clockOf(iso: string): string {
  return clock.format(new Date(iso))
}

function dishwasherDevice(d: NonNullable<DashboardHomeAssistant['dishwasher']>): Device {
  const base = { key: 'dishwasher', icon: deviceIcons.dishwasher, name: 'Geschirrspüler', color: '#fff' }
  if (d.state === 'done') return { ...base, value: 'fertig', share: 1 }
  const share = d.progress !== undefined ? d.progress / 100 : undefined
  if (d.endsAt) return { ...base, lead: 'fertig', value: clockOf(d.endsAt), share }
  return { ...base, value: 'läuft', share }
}

function ovenValue(o: NonNullable<DashboardHomeAssistant['oven']>): string {
  if (o.state === 'hot') return 'noch heiß'
  return o.temperature !== undefined ? `${Math.round(o.temperature)}${NBSP}°C` : 'an'
}

/** The device cards in the fixed order: dishwasher, oven, doorbell, hot water. */
function devicesOf(data: DashboardHomeAssistant): Device[] {
  const devices: Device[] = []
  if (data.dishwasher) devices.push(dishwasherDevice(data.dishwasher))
  if (data.oven) devices.push({ key: 'oven', icon: deviceIcons.oven, name: 'Backofen', value: ovenValue(data.oven) })
  if (data.doorbellAt) devices.push({ key: 'doorbell', icon: deviceIcons.doorbell, name: 'Geklingelt', lead: 'um', value: clockOf(data.doorbellAt) })
  const hotWater = data.hotWater
  if (hotWater?.temperature !== undefined) {
    devices.push({
      key: 'hotwater',
      icon: deviceIcons.hotWater,
      name: 'Warmwasser',
      value: `${Math.round(hotWater.temperature)}°`,
      trail: hotWater.ready ? 'bereit' : 'nicht bereit',
      trailClass: hotWater.ready ? undefined : 'mirror-home__device-note--warn',
      share: hotWater.level,
      color: hotWater.ready ? '#ffa24c' : '#7fc8ff',
    })
  }
  return devices
}

function DeviceCard({ device, wide }: { device: Device; wide: boolean }) {
  let value: ReactNode = device.value
  if (device.lead) value = <><small>{device.lead}</small> {device.value}</>
  if (device.trail) value = <>{device.value} <small className={device.trailClass}>{device.trail}</small></>
  return (
    <li className={`mirror-home__device mirror-home__device--${device.key}${wide ? ' mirror-home__device--wide' : ''}`}>
      <Ring icon={device.icon} share={device.share} color={device.color} />
      <span className="mirror-home__device-text">
        <span className="mirror-home__device-name">{device.name}</span>
        <span className="mirror-home__device-value">{value}</span>
      </span>
    </li>
  )
}

function Room({ room }: { room: HomeAssistantRoom }) {
  const badge = roomBadge(room)
  const note = roomNote(badge, room.target)
  const kind = badge?.kind
  return (
    <li className={`mirror-home__room${kind ? ` mirror-home__room--${kind}` : ''}`}>
      <span className="mirror-home__room-top">
        <span className="mirror-home__room-name">{room.name}</span>
        {badge?.icon && (
          <i className={`bi bi-${badge.icon} mirror-home__room-status mirror-home__room-status--${badge.kind}`} role="img" aria-label={badge.label} title={badge.label} />
        )}
      </span>
      <span className={`mirror-home__room-temperature${badge?.dim ? ' mirror-home__room-temperature--dim' : ''}`}>
        {room.current !== undefined ? `${roomTemperature.format(room.current)}°` : '–'}
      </span>
      {note && <span className={`mirror-home__room-note${kind ? ` mirror-home__room-note--${kind}` : ''}`}>{note}</span>}
    </li>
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
  const devices = devicesOf(data)
  // Even columns: four rooms as 2 x 2, otherwise three across.
  const columns = data.rooms.length === 4 ? 2 : 3
  if (data.hints.length === 0 && devices.length === 0 && data.rooms.length === 0) return null
  return (
    <aside className="mirror-home" aria-label="Zuhause">
      <Title />
      {data.hints.length > 0 && (
        <ul className="mirror-home__hints">
          {data.hints.map((hint, index) => (
            <li key={`hint-${index}`} className={`mirror-home__hint mirror-home__hint--level${hint.level}`}>
              <i className={`bi bi-${hintIcon(hint.type)}`} aria-hidden="true" />
              <span>{hint.text}</span>
            </li>
          ))}
        </ul>
      )}
      {devices.length > 0 && (
        <ul className="mirror-home__devices">
          {devices.map((device, index) => (
            <DeviceCard key={device.key} device={device} wide={devices.length % 2 === 1 && index === devices.length - 1} />
          ))}
        </ul>
      )}
      {data.rooms.length > 0 && data.heating?.presence === 'away' && (
        <p className="mirror-home__setback">
          <i className="bi bi-house-slash" aria-hidden="true" />
          Abgesenkt – niemand zuhause
        </p>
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
    </aside>
  )
}
