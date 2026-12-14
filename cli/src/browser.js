import { execFile } from 'node:child_process'

/**
 * Validates that a URL is safe to open in the system browser (strictly http: or https:,
 * no control characters).
 *
 * @param {string} rawUrl
 * @returns {string} Canonicalized URL string
 */
export function validateBrowserUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || /[\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new Error('Invalid browser URL')
  }
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Disallowed URL scheme: ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL credentials are not allowed')
  }
  return parsed.href
}

/**
 * Open a URL in the system's default browser without invoking a command shell.
 * Fails safely without throwing unhandled exceptions.
 */
export function openBrowser(url) {
  let safeUrl
  try {
    safeUrl = validateBrowserUrl(url)
  } catch {
    return
  }

  const platform = process.platform
  if (platform === 'win32') {
    // explorer.exe delegates to ShellExecute without cmd.exe metacharacter parsing
    execFile('explorer.exe', [safeUrl], { windowsHide: true }, () => {
      // Best-effort launch
    })
  } else if (platform === 'darwin') {
    execFile('open', [safeUrl], () => {
      // Best-effort launch
    })
  } else {
    execFile('xdg-open', [safeUrl], () => {
      // Best-effort launch
    })
  }
}
