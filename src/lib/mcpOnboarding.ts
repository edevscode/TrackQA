import type { McpConnection } from './database.types.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const BASE_SETUP_COMMAND = 'npx trackqa setup' as const
export const connectionFields = 'id,project_id,user_id,approved_by,client_label,token_expires_at,created_at,updated_at,revoked_at' as const

export function mcpSetupCommand(projectId?: string | null): string {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : ''
  if (trimmed && uuid.test(trimmed)) {
    return `${BASE_SETUP_COMMAND} --project ${trimmed.toLowerCase()}`
  }
  return BASE_SETUP_COMMAND
}

export type AuthorizeProjectSelection =
  | { status: 'empty'; selectedId: '' }
  | { status: 'matched'; selectedId: string }
  | { status: 'unavailable'; selectedId: '' }
  | { status: 'default'; selectedId: string }

/**
 * Resolves the initial project selection for /authorize-agent.
 * - When a `?project=` hint matches an eligible owned project, pre-selects it (`matched`).
 * - When a `?project=` hint is supplied but does NOT match any eligible project, returns
 *   `unavailable` with an empty selection rather than silently picking another project.
 *   Treats invalid, missing, archived, and unauthorized IDs identically to avoid leaking
 *   project existence.
 * - When no `?project=` hint is supplied (plain `npx trackqa setup`), selects the first
 *   eligible project (`default`).
 */
export function resolveAuthorizeProjectSelection<T extends { id: string }>(
  eligible: readonly T[],
  requestedProjectId?: string | null,
): AuthorizeProjectSelection {
  if (eligible.length === 0) {
    return { status: 'empty', selectedId: '' }
  }
  const requested = typeof requestedProjectId === 'string' ? requestedProjectId.trim() : ''
  if (requested) {
    if (uuid.test(requested)) {
      const normalized = requested.toLowerCase()
      const matched = eligible.find(project => project.id.toLowerCase() === normalized)
      if (matched) {
        return { status: 'matched', selectedId: matched.id }
      }
    }
    return { status: 'unavailable', selectedId: '' }
  }
  return { status: 'default', selectedId: eligible[0].id }
}
export const mcpTools = [
  { name: 'trackqa_connection_status', description: 'Check the authorized connection and project.' },
  { name: 'trackqa_list_projects', description: 'Show the single approved project.' },
  { name: 'trackqa_list_issues', description: 'List issues in that project.' },
  { name: 'trackqa_get_issue', description: 'Read an issue in that project.' },
  { name: 'trackqa_submit_finding', description: 'Submit a potential bug for human QA/Owner review.' },
] as const

// UUID-derived identifiers keep project configurations independent.
export function mcpSetup(supabaseUrl: string, projectId: string) {
  let url: URL
  try { url = new URL(supabaseUrl) } catch { throw new Error('MCP endpoint configuration is unavailable.') }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/'
    || url.search || url.hash || url.port || !uuid.test(projectId)) {
    throw new Error('MCP endpoint configuration is unavailable.')
  }
  const id = projectId.replaceAll('-', '').toLowerCase()
  return { endpoint: `${url.origin}/functions/v1/trackqa-mcp`, serverName: `trackqa_${id}`,
    envVar: `TRACKQA_MCP_${id.toUpperCase()}_TOKEN`, projectId: projectId.toLowerCase() }
}

export function connectionStatus(connection: McpConnection, enabled: boolean, archived: boolean, memberPresent: boolean, now: number) {
  if (connection.revoked_at) return 'Revoked'
  const expires = Date.parse(connection.token_expires_at)
  if (!Number.isFinite(expires) || expires <= now) return 'Expired'
  if (!connection.user_id || !connection.approved_by || !memberPresent) return 'Unavailable'
  if (archived) return 'Project archived'
  if (!enabled) return 'Project disabled'
  return 'Ready to connect'
}

export type McpClientType = 'generic' | 'claude' | 'codex' | 'vscode'

export function clientConfigSnippet(setup: { endpoint: string; envVar: string }, client: McpClientType): string {
  switch (client) {
    case 'claude':
      return JSON.stringify({
        mcpServers: {
          trackqa: {
            type: 'http',
            url: setup.endpoint,
            headers: {
              Authorization: `Bearer \${${setup.envVar}}`,
            },
          },
        },
      }, null, 2)
    case 'codex':
      return `[mcp_servers.trackqa]\nurl = "${setup.endpoint}"\nbearer_token_env_var = "${setup.envVar}"`
    case 'vscode':
      return JSON.stringify({
        mcpServers: {
          trackqa: {
            url: setup.endpoint,
            headers: {
              Authorization: `Bearer \${${setup.envVar}}`,
            },
          },
        },
      }, null, 2)
    case 'generic':
    default:
      return `Endpoint: ${setup.endpoint}\nHeader: Authorization: Bearer <TOKEN>\nEnvironment: ${setup.envVar}=<TOKEN>`
  }
}
