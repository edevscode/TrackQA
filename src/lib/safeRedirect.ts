/**
 * Validates a post-authentication redirect target so only relative same-origin
 * application paths are permitted. Prevents uncaught router crashes and provides
 * defense-in-depth against open redirects.
 */
export function safeRedirect(raw: string | null | undefined, fallback = '/dashboard'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback
  }
  try {
    const base = 'https://trackqa.local'
    const parsed = new URL(trimmed, base)
    if (parsed.origin !== base) return fallback
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return fallback
  }
}
