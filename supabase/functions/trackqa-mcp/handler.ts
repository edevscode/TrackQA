import { createMcpHandler, hostHeaderValidationResponse, originValidationResponse } from '@modelcontextprotocol/server'
import { denyAccess, permittedAccess } from './access.ts'
import type { Authorize, ConnectionAccess } from './access.ts'
import { createMockDataAccess } from './mock-data.ts'
import type { DataAccess } from './mock-data.ts'
import { createServer } from './tools.ts'

export const MAX_REQUEST_BYTES = 32_768

interface EndpointOptions {
  // Trusted in-process authorizer; the Edge entry point installs bearer auth.
  // The factory itself remains default-deny. No header-based mock identity.
  authorize?: Authorize
  data?: DataAccess | ((access: Readonly<ConnectionAccess>) => DataAccess)
  dataSource?: 'mock' | 'database'
  allowedHostnames?: string[]
  allowedOriginHostnames?: string[]
}

function failure(status: number, message: string, extraHeaders: Record<string, string> = {}): Response {
  return Response.json({ error: message }, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...(status === 401 ? { 'WWW-Authenticate': 'Bearer realm="trackqa-mcp"' } : {}),
      ...extraHeaders,
    },
  })
}

function isBatchJson(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]
    // Skip UTF-8 BOM (0xEF 0xBB 0xBF) at index 0
    if (i === 0 && bytes.length >= 3 && b === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      i += 2
      continue
    }
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue
    return b === 0x5b // '['
  }
  return false
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body) return new Uint8Array(0)
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

export function createEndpoint(options: EndpointOptions = {}) {
  const authorize = options.authorize ?? denyAccess
  const hosts = [...(options.allowedHostnames ?? ['localhost', '127.0.0.1'])]
  const origins = [...(options.allowedOriginHostnames ?? [])]

  return {
    async fetch(request: Request): Promise<Response> {
      // The SDK parses Host as a URL; reject userinfo, paths, escapes and other
      // non-authority syntax before that parser can normalize them into a match.
      const host = request.headers.get('host')
      if (host && !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]+)?$/i.test(host)) return failure(403, 'Invalid Host header.')
      const rejected = hostHeaderValidationResponse(request, hosts) ?? originValidationResponse(request, origins)
      if (rejected) {
        const headers = new Headers(rejected.headers)
        headers.set('Cache-Control', 'no-store')
        return new Response(rejected.body, { status: rejected.status, statusText: rejected.statusText, headers })
      }

      // Reject unsupported HTTP methods and declared oversized payloads before hitting DB auth.
      if (request.method !== 'POST') {
        return failure(405, 'Method not allowed.', { Allow: 'POST' })
      }
      const declaredLength = request.headers.get('content-length')
      if (declaredLength !== null && /^\d+$/.test(declaredLength.trim()) && Number(declaredLength.trim()) > MAX_REQUEST_BYTES) {
        return failure(413, 'Request body too large.')
      }

      let identity
      try { identity = await authorize(request) }
      catch { return failure(503, 'Authorization unavailable.') }
      if (identity === null) return failure(401, 'Authentication required.')
      const access = permittedAccess(identity)
      if (!access) return failure(403, 'Connection unavailable.')

      // Bound actual request bytes and reject JSON-RPC batch arrays to prevent RPC amplification.
      let rawBytes: Uint8Array<ArrayBuffer> | null
      try {
        rawBytes = await readBoundedBody(request, MAX_REQUEST_BYTES)
      } catch {
        return failure(400, 'Invalid request body.')
      }
      if (rawBytes === null) return failure(413, 'Request body too large.')
      if (isBatchJson(rawBytes)) {
        return Response.json(
          { jsonrpc: '2.0', error: { code: -32600, message: 'Batch requests are not supported.' }, id: null },
          { status: 400, headers: { 'Cache-Control': 'no-store' } },
        )
      }

      const bufferedRequest = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: rawBytes,
      })

      // Each request captures its own validated immutable identity. No global
      // current-user variable, session map, or shared mutable server instance.
      const protocol = createMcpHandler(() => {
        if (options.dataSource === 'database' && !options.data) throw new Error('Data unavailable.')
        const data = typeof options.data === 'function' ? options.data(access) : options.data ?? createMockDataAccess()
        return createServer(access, data, options.dataSource)
      }, {
        legacy: 'stateless', maxRequestBodySize: MAX_REQUEST_BYTES,
        maxSubscriptions: 0, keepAliveMs: 0,
      })
      try {
        const response = await protocol.fetch(bufferedRequest)
        response.headers.set('Cache-Control', 'no-store')
        return response
      } catch {
        return failure(500, 'MCP request failed.')
      } finally {
        await protocol.close()
      }
    },
  }
}
