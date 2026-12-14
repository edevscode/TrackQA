import { supabase } from './supabase'

/**
 * Explicit non-secret columns on `public.projects`.
 * Deliberately excludes `access_code`, which is restricted to project owners
 * via `get_project_access_code`.
 */
export const PROJECT_PUBLIC_COLUMNS =
  'id, name, key, description, owner_id, issue_seq, archived, archived_at, created_at, updated_at, timezone, mcp_enabled' as const

/**
 * Fetches the project self-enrollment access code for a project owner.
 * Uses the owner-only `get_project_access_code` RPC, with a graceful pre-migration
 * fallback so frontend rollout never breaks before migration 0036 is applied.
 */
export async function fetchOwnerAccessCode(projectId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('get_project_access_code', {
    p_project_id: projectId,
  })

  if (!error) {
    return typeof data === 'string' && data.length > 0 ? data : null
  }

  // Graceful pre-migration fallback if migration 0036 has not yet been applied remotely.
  if (error.code === 'PGRST202' || /get_project_access_code/i.test(error.message ?? '')) {
    const fallback = await supabase
      .from('projects')
      .select('access_code')
      .eq('id', projectId)
      .maybeSingle()
    if (!fallback.error && fallback.data?.access_code) {
      return fallback.data.access_code
    }
  }

  return null
}
