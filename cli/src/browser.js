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
 * Open a URL in the system's default browser without interpolating the URL into a shell command.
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
    // Pass the validated URL via an environment variable so neither cmd.exe nor
    // PowerShell ever parses URL metacharacters (&, %, etc.), then open via ShellExecute.
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-Command',
        'Start-Process -FilePath $env:TRACKQA_OPEN_URL',
      ],
      {
        windowsHide: true,
        env: { ...process.env, TRACKQA_OPEN_URL: safeUrl },
      },
      err => {
        if (err) {
          execFile('rundll32.exe', ['url.dll,FileProtocolHandler', safeUrl], { windowsHide: true }, () => {})
        }
      },
    )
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
