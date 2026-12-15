import http from 'node:http'
import crypto from 'node:crypto'
import { openBrowser } from './browser.js'
import { verifyMcpConnection, validateMcpEndpoint } from './verify.js'

import * as antigravity from './clients/antigravity.js'
import * as vscode from './clients/vscode.js'
import * as claude from './clients/claude.js'
import * as windsurf from './clients/windsurf.js'
import * as codex from './clients/codex.js'

const CLIENTS = [antigravity, claude, vscode, windsurf, codex]
const TOKEN_PATTERN = /^tqm_[0-9a-f]{64}$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])
const MAX_CALLBACK_BODY_BYTES = 4096

export function validateProjectId(rawProjectId) {
  const trimmed = typeof rawProjectId === 'string' ? rawProjectId.trim() : ''
  if (!trimmed) {
    throw new Error(
      'A project ID is required. Copy the full setup command (npx trackqa setup --project <project-id>) from TrackQA -> Project Settings -> AI Integrations.',
    )
  }
  if (!UUID_PATTERN.test(trimmed)) {
    throw new Error(
      'Invalid --project value. Expected a valid TrackQA project ID copied from Project Settings -> AI Integrations.',
    )
  }
  return trimmed.toLowerCase()
}

export function validateAppUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || /[\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new Error('Invalid TrackQA app URL')
  }
  const parsed = new URL(rawUrl)
  const isLocalHttp = parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname)
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error('TrackQA app URL must use HTTPS (or http://127.0.0.1 / http://localhost for local dev)')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('TrackQA app URL must not include credentials, query strings, or fragments')
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  return { originUrl: `${parsed.origin}${cleanPath}`, origin: parsed.origin, isLocal: isLocalHttp }
}

export function safeTimingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

export function sanitizeTerminalText(value, fallback = 'TrackQA Project') {
  if (typeof value !== 'string') return fallback
  // Strip ANSI CSI/OSC escape sequences and C0/C1 control characters
  const cleaned = value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/[\x00-\x1f\x7f-\x9f]/g, '')
    .trim()
  return cleaned ? cleaned.slice(0, 120) : fallback
}

export function validateCallbackParams({ token, projectId, endpoint, allowLocal = false }) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    return { ok: false, error: 'Invalid authorization token format.' }
  }
  if (typeof projectId !== 'string' || !UUID_PATTERN.test(projectId)) {
    return { ok: false, error: 'Invalid project identifier format.' }
  }
  try {
    const safeEndpoint = validateMcpEndpoint(endpoint, { allowLocal })
    return { ok: true, token, projectId: projectId.toLowerCase(), endpoint: safeEndpoint }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid MCP endpoint.' }
  }
}

function readBoundedRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let done = false

    req.on('data', chunk => {
      if (done) return
      total += chunk.length
      if (total > maxBytes) {
        done = true
        reject(new Error('Callback payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!done) {
        done = true
        resolve(Buffer.concat(chunks).toString('utf8'))
      }
    })
    req.on('error', err => {
      if (!done) {
        done = true
        reject(err)
      }
    })
  })
}

/**
 * Starts the ephemeral IPv4 loopback callback server on 127.0.0.1.
 * Prefers CORS-locked POST /callback (so the bearer token never enters URLs or
 * browser history) while retaining GET /callback compatibility for legacy pages.
 */
export function createCallbackServer({ expectedState, expectedOrigin, expectedProjectId = null, allowLocal = false }) {
  return new Promise((resolve, reject) => {
    let capturedResolve
    let boundPort = 0
    const promise = new Promise((res) => {
      capturedResolve = res
    })

    const server = http.createServer(async (req, res) => {
      const BASE_HEADERS = {
        'Cache-Control': 'no-store, no-cache, private, must-revalidate',
        'Pragma': 'no-cache',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      }
      const HTML_HEADERS = { ...BASE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' }
      const JSON_HEADERS = { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }

      // Guard against DNS rebinding: require Host to match this exact loopback listener
      const hostHeader = (req.headers.host || '').toLowerCase()
      if (hostHeader !== `127.0.0.1:${boundPort}`) {
        res.writeHead(403, JSON_HEADERS)
        res.end(JSON.stringify({ error: 'Invalid Host header.' }))
        return
      }

      if (!req.url || !req.url.startsWith('/callback')) {
        res.writeHead(404, HTML_HEADERS)
        res.end('Not Found')
        return
      }

      let parsedUrl
      try {
        parsedUrl = new URL(req.url, `http://127.0.0.1:${boundPort}`)
      } catch {
        res.writeHead(400, HTML_HEADERS)
        res.end('<h3>Malformed callback request.</h3>')
        return
      }

      if (parsedUrl.pathname !== '/callback') {
        res.writeHead(404, HTML_HEADERS)
        res.end('Not Found')
        return
      }

      // 1. CORS preflight for POST /callback locked strictly to expectedOrigin
      if (req.method === 'OPTIONS') {
        const origin = req.headers.origin
        if (!origin || origin !== expectedOrigin) {
          res.writeHead(403, JSON_HEADERS)
          res.end(JSON.stringify({ error: 'Origin not allowed.' }))
          return
        }
        res.writeHead(204, {
          ...BASE_HEADERS,
          'Access-Control-Allow-Origin': expectedOrigin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Vary': 'Origin',
        })
        res.end()
        return
      }

      // 2. Preferred POST /callback (no token in URL or browser history)
      if (req.method === 'POST') {
        const origin = req.headers.origin
        if (!origin || origin !== expectedOrigin) {
          res.writeHead(403, JSON_HEADERS)
          res.end(JSON.stringify({ error: 'Origin not allowed.' }))
          return
        }
        const corsJsonHeaders = {
          ...JSON_HEADERS,
          'Access-Control-Allow-Origin': expectedOrigin,
          'Vary': 'Origin',
        }

        let payload
        try {
          const rawBody = await readBoundedRequestBody(req, MAX_CALLBACK_BODY_BYTES)
          payload = JSON.parse(rawBody)
        } catch {
          res.writeHead(400, corsJsonHeaders)
          res.end(JSON.stringify({ error: 'Invalid callback payload.' }))
          return
        }

        if (!payload || typeof payload !== 'object' || !safeTimingEqual(payload.state, expectedState)) {
          res.writeHead(400, corsJsonHeaders)
          res.end(JSON.stringify({ error: 'Invalid state parameter.' }))
          return
        }

        if (payload.error === 'cancelled') {
          res.writeHead(200, corsJsonHeaders)
          res.end(JSON.stringify({ ok: true, cancelled: true }))
          server.close()
          capturedResolve({ cancelled: true })
          return
        }

        const validated = validateCallbackParams({
          token: payload.token,
          projectId: payload.project_id,
          endpoint: payload.endpoint,
          allowLocal,
        })

        if (!validated.ok) {
          res.writeHead(400, corsJsonHeaders)
          res.end(JSON.stringify({ error: validated.error }))
          return
        }

        if (expectedProjectId && validated.projectId !== expectedProjectId) {
          res.writeHead(400, corsJsonHeaders)
          res.end(JSON.stringify({ error: 'Authorized project does not match the requested --project ID.' }))
          return
        }

        res.writeHead(200, corsJsonHeaders)
        res.end(JSON.stringify({ ok: true }))
        server.close()
        capturedResolve({
          cancelled: false,
          token: validated.token,
          projectId: validated.projectId,
          projectName: sanitizeTerminalText(payload.project_name, 'TrackQA Project'),
          endpoint: validated.endpoint,
        })
        return
      }

      // 3. Backward-compatible GET /callback fallback
      if (req.method !== 'GET') {
        res.writeHead(405, HTML_HEADERS)
        res.end('<h3>Method Not Allowed.</h3>')
        return
      }

      const receivedState = parsedUrl.searchParams.get('state')
      const error = parsedUrl.searchParams.get('error')
      const token = parsedUrl.searchParams.get('token')
      const projectId = parsedUrl.searchParams.get('project_id')
      const projectName = parsedUrl.searchParams.get('project_name')
      const endpoint = parsedUrl.searchParams.get('endpoint')

      if (!safeTimingEqual(receivedState, expectedState)) {
        res.writeHead(400, HTML_HEADERS)
        res.end('<h3>Invalid state parameter. Authorization rejected.</h3>')
        return
      }

      if (error === 'cancelled') {
        res.writeHead(200, HTML_HEADERS)
        res.end(`
          <!DOCTYPE html>
          <html>
            <head>
              <meta name="referrer" content="no-referrer" />
            </head>
            <body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc;">
              <div style="text-align:center;padding:32px;background:white;border-radius:12px;box-shadow:0 4px 6px -1px rgb(0 0 0/0.1);max-width:400px;">
                <h2 style="color:#0f172a;margin-top:0;">Setup Cancelled</h2>
                <p style="color:#64748b;">You cancelled authorization. You can close this tab.</p>
              </div>
              <script>
                if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
                  window.history.replaceState({}, '', window.location.pathname);
                }
              </script>
            </body>
          </html>
        `)
        server.close()
        capturedResolve({ cancelled: true })
        return
      }

      const validated = validateCallbackParams({
        token,
        projectId,
        endpoint,
        allowLocal,
      })

      if (!validated.ok) {
        res.writeHead(400, HTML_HEADERS)
        res.end('<h3>Invalid or incomplete authorization parameters.</h3>')
        return
      }

      if (expectedProjectId && validated.projectId !== expectedProjectId) {
        res.writeHead(400, HTML_HEADERS)
        res.end('<h3>Authorized project does not match the requested project ID.</h3>')
        return
      }

      res.writeHead(200, HTML_HEADERS)
      res.end(`
        <!DOCTYPE html>
        <html>
          <head>
            <meta name="referrer" content="no-referrer" />
          </head>
          <body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc;">
            <div style="text-align:center;padding:32px;background:white;border-radius:12px;box-shadow:0 4px 6px -1px rgb(0 0 0/0.1);max-width:400px;">
              <div style="width:48px;height:48px;margin:0 auto 16px;background:#dcfce7;border-radius:50%;display:flex;align-items:center;justify-content:center;">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
              </div>
              <h2 style="color:#0f172a;margin-top:0;">TrackQA Authorized!</h2>
              <p style="color:#64748b;">Return to your terminal to see configuration results.</p>
            </div>
            <script>
              if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
                window.history.replaceState({}, '', window.location.pathname);
              }
            </script>
          </body>
        </html>
      `)

      server.close()
      capturedResolve({
        cancelled: false,
        token: validated.token,
        projectId: validated.projectId,
        projectName: sanitizeTerminalText(projectName, 'TrackQA Project'),
        endpoint: validated.endpoint,
      })
    })

    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      boundPort = address.port
      resolve({ port: boundPort, resultPromise: promise, server })
    })

    server.on('error', reject)
  })
}

export async function runSetup(options = {}) {
  const rawAppUrl = options.appUrl || process.env.TRACKQA_APP_URL || 'https://trackqa.vercel.app'
  let appUrl
  let appOrigin
  let isLocalApp
  let requiredProjectId
  try {
    const validated = validateAppUrl(rawAppUrl)
    appUrl = validated.originUrl
    appOrigin = validated.origin
    isLocalApp = validated.isLocal
    requiredProjectId = validateProjectId(options.project)
  } catch (err) {
    console.error(`  [!] Error: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }

  const state = crypto.randomBytes(32).toString('hex')

  console.log('\n  ╭──────────────────────────────────────────────────────────╮')
  console.log('  │                 TrackQA AI Agent Setup                   │')
  console.log('  ╰──────────────────────────────────────────────────────────╯\n')

  // 1. Start loopback server
  const { port, resultPromise } = await createCallbackServer({
    expectedState: state,
    expectedOrigin: appOrigin,
    expectedProjectId: requiredProjectId,
    allowLocal: isLocalApp,
  })

  // 2. Open browser (requests secure POST callback mode, strictly locked to requiredProjectId)
  const authUrl = `${appUrl}/authorize-agent?port=${port}&state=${state}&mode=post&project=${encodeURIComponent(requiredProjectId)}`

  console.log('  Opening your browser to authorize TrackQA...')
  console.log(`  Browser URL: ${authUrl}\n`)
  console.log('  Waiting for browser authorization... (Press Ctrl+C to cancel)\n')

  openBrowser(authUrl)

  // 3. Await callback with 120s timeout
  let timeoutId
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('Authorization timed out after 120 seconds')), 120000)
    if (timeoutId.unref) timeoutId.unref()
  })

  let authData
  try {
    authData = await Promise.race([resultPromise, timeoutPromise])
  } catch (err) {
    console.error(`  [!] Error: ${err.message}\n`)
    process.exit(1)
  } finally {
    clearTimeout(timeoutId)
  }

  if (authData.cancelled) {
    console.log('  [-] Setup was cancelled in the browser.\n')
    process.exit(0)
  }

  const { token, projectId, projectName, endpoint } = authData
  console.log(`  ✓ Authorized for project: ${projectName} (${projectId})`)

  // 4. Test live MCP connectivity
  process.stdout.write('  → Verifying remote MCP endpoint connection... ')
  const verification = await verifyMcpConnection(endpoint, token, { allowLocal: isLocalApp })
  if (verification.ok) {
    console.log('OK (Live MCP ready)')
  } else {
    console.log(`Warning (${verification.error})`)
  }

  // 5. Discover and configure clients
  console.log('\n  Configuring AI Coding Assistants:')
  const results = []

  for (const client of CLIENTS) {
    try {
      if (!client.isInstalled()) {
        results.push({ name: client.name, status: 'skipped', message: 'Not detected' })
        continue
      }

      const res = await client.configure({ endpoint, token, projectId, projectName })
      if (res.ok) {
        results.push({ name: client.name, status: 'configured', path: res.targetPath })
      } else {
        results.push({ name: client.name, status: 'failed', message: res.error || 'Configuration failed' })
      }
    } catch (clientErr) {
      results.push({ name: client.name, status: 'failed', message: clientErr.message })
    }
  }

  for (const r of results) {
    if (r.status === 'configured') {
      console.log(`    [✓] ${r.name.padEnd(20)} -> Configured (${r.path})`)
    } else if (r.status === 'skipped') {
      console.log(`    [-] ${r.name.padEnd(20)} -> Skipped (${r.message})`)
    } else {
      console.log(`    [!] ${r.name.padEnd(20)} -> Failed (${r.message})`)
    }
  }

  console.log('\n  ✓ Setup complete! You can close this terminal window now.\n')
  console.log('  Next steps:')
  console.log('    1. If your AI IDE was already open, refresh MCP servers or reload the window')
  console.log('       so it loads the updated project token.')
  console.log('    2. Paste this into your AI chat to verify the connection:')
  console.log(`       "Check my TrackQA MCP connection and confirm I am connected to ${projectName}."\n`)
}
