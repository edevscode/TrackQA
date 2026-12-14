const MAX_VERIFY_RESPONSE_BYTES = 65_536
const TOKEN_PATTERN = /^tqm_[0-9a-f]{64}$/
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])

/**
 * Validates that an MCP endpoint URL is HTTPS (or localhost HTTP when explicitly allowed),
 * carries no embedded credentials/query/hash, and targets `/functions/v1/trackqa-mcp`.
 *
 * @param {string} endpoint
 * @param {{ allowLocal?: boolean }} [options]
 * @returns {string} Canonical endpoint URL
 */
export function validateMcpEndpoint(endpoint, { allowLocal = false } = {}) {
  if (typeof endpoint !== 'string' || !endpoint.trim() || /[\x00-\x1f\x7f]/.test(endpoint)) {
    throw new Error('Invalid MCP endpoint URL (must be HTTPS /functions/v1/trackqa-mcp)')
  }

  let parsed
  try {
    parsed = new URL(endpoint)
  } catch {
    throw new Error('Invalid MCP endpoint URL (must be HTTPS /functions/v1/trackqa-mcp)')
  }

  const isLocalHttp = allowLocal && parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname)
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error('Invalid MCP endpoint URL (must use HTTPS)')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Invalid MCP endpoint URL (credentials, query, and hash are disallowed)')
  }
  if (parsed.pathname !== '/functions/v1/trackqa-mcp') {
    throw new Error('Invalid MCP endpoint URL (unexpected HTTPS path)')
  }

  return `${parsed.origin}${parsed.pathname}`
}

async function readBoundedText(response, maxBytes) {
  if (!response.body) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('MCP verification response exceeded size limit')
    }
    return text
  }

  const reader = response.body.getReader()
  const chunks = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('MCP verification response exceeded size limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8')
}

/**
 * Verify remote TrackQA MCP connection status.
 */
export async function verifyMcpConnection(endpoint, token, options = {}) {
  try {
    const safeEndpoint = validateMcpEndpoint(endpoint, options)
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
      return { ok: false, error: 'Invalid MCP bearer token format (HTTPS verification skipped)' }
    }

    const response = await fetch(safeEndpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'verify-1',
        method: 'tools/call',
        params: {
          name: 'trackqa_connection_status',
          arguments: {},
        },
      }),
      signal: AbortSignal.timeout(10000),
    })

    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status} from MCP endpoint` }
    }

    const contentType = response.headers.get('content-type') || ''
    const rawText = await readBoundedText(response, MAX_VERIFY_RESPONSE_BYTES)
    let data

    if (contentType.includes('text/event-stream')) {
      const line = rawText.split('\n').find(l => l.startsWith('data: '))
      data = line ? JSON.parse(line.slice(6)) : {}
    } else {
      data = JSON.parse(rawText)
    }

    if (data.error) {
      return { ok: false, error: data.error.message || 'MCP error' }
    }

    const text = data.result?.content?.[0]?.text
    const status = text ? JSON.parse(text) : data.result?.structuredContent
    return { ok: true, status }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
