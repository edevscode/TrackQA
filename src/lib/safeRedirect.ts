const POST_AUTH_REDIRECT_KEY = 'trackqa:postAuthRedirect'
const POST_AUTH_REDIRECT_TTL_MS = 5 * 60 * 1000
const NON_PERSISTED_REDIRECT_PATHS = new Set([
  '/',
  '/dashboard',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
])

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

function getDefaultSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null
  } catch {
    return null
  }
}

function validatePersistableRedirect(raw: string | null | undefined): string | null {
  const safe = safeRedirect(raw, '')
  if (!safe) return null
  try {
    const parsed = new URL(safe, 'https://trackqa.local')
    if (NON_PERSISTED_REDIRECT_PATHS.has(parsed.pathname)) return null
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return null
  }
}

/**
 * Stores a validated, short-lived, tab-scoped redirect target (such as
 * `/authorize-agent?...`) before leaving the app for OAuth sign-in.
 */
export function savePendingAuthRedirect(
  raw: string | null | undefined,
  storage: Storage | null = getDefaultSessionStorage(),
  now = Date.now(),
): string | null {
  const target = validatePersistableRedirect(raw)
  if (!storage) return target
  try {
    if (!target) {
      storage.removeItem(POST_AUTH_REDIRECT_KEY)
      return null
    }
    storage.setItem(
      POST_AUTH_REDIRECT_KEY,
      JSON.stringify({ target, expiresAt: now + POST_AUTH_REDIRECT_TTL_MS }),
    )
    return target
  } catch {
    return target
  }
}

export function clearPendingAuthRedirect(
  storage: Storage | null = getDefaultSessionStorage(),
): void {
  if (!storage) return
  try {
    storage.removeItem(POST_AUTH_REDIRECT_KEY)
  } catch {
    // Ignore storage access errors in restricted browsing modes.
  }
}

/**
 * Pure read of any valid, unexpired pending post-auth redirect so React renders
 * (including StrictMode double-renders) stay idempotent before clearing on arrival.
 */
export function peekPendingAuthRedirect(
  storage: Storage | null = getDefaultSessionStorage(),
  now = Date.now(),
): string | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(POST_AUTH_REDIRECT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { target?: unknown; expiresAt?: unknown }
    if (
      typeof parsed?.target !== 'string' ||
      typeof parsed?.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt) ||
      parsed.expiresAt <= now
    ) {
      storage.removeItem(POST_AUTH_REDIRECT_KEY)
      return null
    }
    const target = validatePersistableRedirect(parsed.target)
    if (!target) {
      storage.removeItem(POST_AUTH_REDIRECT_KEY)
      return null
    }
    return target
  } catch {
    try {
      storage.removeItem(POST_AUTH_REDIRECT_KEY)
    } catch {
      // Ignore storage access errors
    }
    return null
  }
}
