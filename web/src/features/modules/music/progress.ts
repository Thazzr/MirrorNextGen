/**
 * Seconds played, rounded down, or null without a duration (no bar, no times).
 * A playing track is extrapolated from `positionAt`; a paused one stays where it was.
 */
export function progress(
  position: number | undefined,
  positionAt: string | undefined,
  duration: number | undefined,
  state: 'playing' | 'paused',
  now: number,
): number | null {
  if (duration === undefined) return null
  let seconds = position ?? 0
  if (state === 'playing' && positionAt !== undefined) {
    const at = Date.parse(positionAt)
    if (!Number.isNaN(at)) seconds += (now - at) / 1000
  }
  return Math.floor(Math.min(Math.max(seconds, 0), duration))
}

const pad = (n: number) => String(n).padStart(2, '0')

/** m:ss, from one hour on h:mm:ss. */
export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}
