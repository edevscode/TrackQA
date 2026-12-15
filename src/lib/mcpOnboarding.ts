import type { McpConnection } from './database.types.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const BASE_SETUP_COMMAND = 'npx trackqa setup' as const
export const connectionFields = 'id,project_id,user_id,approved_by,client_label,token_expires_at,created_at,updated_at,revoked_at' as const

export function isValidProjectId(projectId?: string | null): boolean {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : ''
  return Boolean(trimmed && uuid.test(trimmed))
}

export function mcpSetupCommand(projectId?: string | null): string | null {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : ''
  if (trimmed && uuid.test(trimmed)) {
    return `${BASE_SETUP_COMMAND} --project ${trimmed.toLowerCase()}`
  }
  return null
}

export type AuthorizeProjectSelection =
  | { status: 'missing_project'; selectedId: '' }
  | { status: 'matched'; selectedId: string }
  | { status: 'unavailable'; selectedId: '' }

/**
 * Resolves the target project for /authorize-agent.
 * A valid `?project=<uuid>` parameter is strictly required — plain setup without
 * a project ID is not permitted and never falls back to a project dropdown.
 * Treats missing ownership, archived projects, non-existent IDs, and malformed
 * non-empty IDs identically (`unavailable`) to avoid leaking project existence.
 */
export function resolveAuthorizeProjectSelection<T extends { id: string }>(
  eligible: readonly T[],
  requestedProjectId?: string | null,
): AuthorizeProjectSelection {
  const requested = typeof requestedProjectId === 'string' ? requestedProjectId.trim() : ''
  if (!requested) {
    return { status: 'missing_project', selectedId: '' }
  }
  if (!uuid.test(requested)) {
    return { status: 'unavailable', selectedId: '' }
  }
  const normalized = requested.toLowerCase()
  const matched = eligible.find(project => project.id.toLowerCase() === normalized)
  if (matched) {
    return { status: 'matched', selectedId: matched.id }
  }
  return { status: 'unavailable', selectedId: '' }
}

export type McpPromptGuideId = 'verify' | 'issues' | 'finding'

export interface McpPromptGuide {
  id: McpPromptGuideId
  label: string
  hint: string
  prompt: string
}

function sanitizePromptSegment(value: string | null | undefined, maxLen: number): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

/**
 * Generates copy-paste prompts users can run inside any MCP-connected AI chat
 * (Antigravity, Claude Code, VS Code, Windsurf, Codex) to verify connection
 * health and use TrackQA workflows safely.
 */
export function mcpPromptGuides(project: { key?: string | null; name?: string | null }): readonly McpPromptGuide[] {
  const key = sanitizePromptSegment(project.key, 16)
  const name = sanitizePromptSegment(project.name, 120)
  const projectLabel = key && name ? `[${key}] ${name}` : name || (key ? `[${key}]` : 'this project')

  return [
    {
      id: 'verify',
      label: 'Verify Connection',
      hint: 'Read-only check — confirms your AI is connected to this exact project and catches stale IDE tokens.',
      prompt: `Check my TrackQA MCP connection using trackqa_connection_status and trackqa_list_projects. Confirm whether I am connected to ${projectLabel}. If you get Unauthorized or a different project, remind me to refresh MCP servers or reload my IDE.`,
    },
    {
      id: 'issues',
      label: 'List Open Issues',
      hint: 'Fetches open issues in this project and summarizes what to prioritize next.',
      prompt: `Use TrackQA MCP to list open issues in ${projectLabel} and summarize the highest-priority bugs I should work on first.`,
    },
    {
      id: 'finding',
      label: 'Submit Finding',
      hint: 'Guides your AI to submit structured, evidence-backed findings for human QA review.',
      prompt: `Inspect this workspace for bugs in [describe feature or area]. For any real defect you verify in code, submit a structured finding to TrackQA using trackqa_submit_finding with clear steps to reproduce, expected vs actual results, and file/line evidence.`,
    },
  ]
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
