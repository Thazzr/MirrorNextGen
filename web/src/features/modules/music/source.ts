/** Bootstrap icon (without the `bi-` prefix) for a playback source, or undefined when none is known. */
export function sourceIcon(source: string | undefined): string | undefined {
  const s = source?.toLowerCase() ?? ''
  if (s.includes('spotify')) return 'spotify'
  if (s.includes('apple')) return 'apple'
  if (s.includes('youtube')) return 'youtube'
  if (s.includes('radio') || s.includes('tunein')) return 'broadcast'
  return undefined
}
