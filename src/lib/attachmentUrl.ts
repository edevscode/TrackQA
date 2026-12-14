/**
 * Validates that a legacy Cloudinary attachment URL uses HTTPS on `res.cloudinary.com`
 * with no credentials or custom port, and is pinned to the configured cloud name when set.
 */
export function isAllowedLegacyCloudinaryUrl(rawUrl: string, cloudName?: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'res.cloudinary.com') {
      return false
    }
    if (parsed.username || parsed.password || parsed.port) return false
    const cleanCloud = cloudName?.trim()
    if (cleanCloud) {
      return parsed.pathname.startsWith(`/${cleanCloud}/`)
    }
    return parsed.pathname.length > 1
  } catch {
    return false
  }
}

const SUPABASE_AVATAR_PREFIX = '/storage/v1/object/public/avatars/'

/**
 * Validates that a profile avatar URL uses HTTPS on a trusted avatar host
 * (pinned Cloudinary cloud, Google OAuth avatar CDN, or Supabase public avatars bucket)
 * with no embedded credentials or custom ports.
 */
export function isAllowedAvatarUrl(
  rawUrl: string | null | undefined,
  cloudName?: string,
): boolean {
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password || parsed.port) return false

    const host = parsed.hostname.toLowerCase()
    if (host === 'res.cloudinary.com') {
      return isAllowedLegacyCloudinaryUrl(rawUrl, cloudName)
    }
    if (host === 'googleusercontent.com' || host.endsWith('.googleusercontent.com')) {
      return parsed.pathname.length > 1
    }
    if (/^[a-z0-9-]+\.supabase\.co$/.test(host)) {
      return (
        parsed.pathname.startsWith(SUPABASE_AVATAR_PREFIX) &&
        parsed.pathname.length > SUPABASE_AVATAR_PREFIX.length
      )
    }
    return false
  } catch {
    return false
  }
}
