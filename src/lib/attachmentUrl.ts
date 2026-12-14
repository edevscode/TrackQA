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
