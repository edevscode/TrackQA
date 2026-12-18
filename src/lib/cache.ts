import { supabase } from './supabase'
import type {
  Issue,
  IssuePriority,
  IssueStatus,
  NotificationPreferences,
  Project,
  ProjectDashboardStats,
  ProjectInvitation,
  ProjectRole,
  IssueDeadlines,
} from './database.types'
import type { DeadlineFilter, DeadlineSort } from './deadlines'
import type { IssueLifecycle } from './issueWork'
import {
  buildDeadlineAlerts,
  type DeadlineAlertRow,
  type LiveRemindersBundle,
  type NotificationQaContext,
  type PendingAiFindingAlert,
  type RichNotificationItem,
} from './notifications'

import { MemoryCache } from './memoryCache'

const DEFAULT_TTL_MS = 60 * 1000

export const queryCache = new MemoryCache()

export function invalidateProjectCache(projectId: string): void {
  queryCache.invalidate(new RegExp(`^(dashboard|issues|mytasks|members|project_settings):${projectId}`))
  queryCache.invalidate(/^live_reminders:/)
}

export function invalidateMyTasksCache(projectId?: string, userId?: string): void {
  if (projectId && userId) {
    queryCache.invalidate(new RegExp(`^mytasks:${projectId}:${userId}`))
  } else if (projectId) {
    queryCache.invalidate(new RegExp(`^mytasks:${projectId}`))
  } else {
    queryCache.invalidate(new RegExp(`^mytasks:`))
  }
}

export function invalidateMembersCache(projectId: string): void {
  queryCache.invalidate(new RegExp(`^(members|project_settings):${projectId}`))
}

export function invalidateNotificationsCache(userId?: string): void {
  if (userId) {
    queryCache.invalidate(new RegExp(`^(notifications|live_reminders):${userId}`))
  } else {
    queryCache.invalidate(/^(notifications|live_reminders):/)
  }
}

export function invalidateProjectSettingsCache(projectId: string): void {
  queryCache.invalidate(new RegExp(`^project_settings:${projectId}`))
}

export function invalidateAccountSettingsCache(userId?: string): void {
  if (userId) {
    queryCache.invalidate(new RegExp(`^account_preferences:${userId}`))
  } else {
    queryCache.invalidate(new RegExp(`^account_preferences:`))
  }
}

// ---------------------------------------------------------------------------
// 1. Dashboard Cache & Fetcher
// ---------------------------------------------------------------------------

export type DashboardRecentIssue = Pick<
  Issue,
  'id' | 'issue_number' | 'title' | 'status' | 'priority'
> & { assignee: { full_name: string | null; avatar_url: string | null } | null }

export type DashboardTask = Pick<
  Issue,
  'id' | 'issue_number' | 'title' | 'status' | 'updated_at' | 'reporter_id' | 'assignee_id'
>

export type DashboardData = {
  stats: ProjectDashboardStats | null
  recentIssues: DashboardRecentIssue[]
  myTasks: DashboardTask[]
  unassignedCount: number
}

export async function fetchDashboardData(
  projectId: string,
  userId: string,
  options?: { forceRefresh?: boolean; ttlMs?: number; lifecycle?: IssueLifecycle },
): Promise<DashboardData> {
  const scopeVersion = queryCache.scopeVersion
  const lifecycle = options?.lifecycle ?? 'active'
  const cacheKey = `dashboard:${projectId}:${userId}:${lifecycle}`

  if (!options?.forceRefresh) {
    const cached = queryCache.get<DashboardData>(cacheKey)
    if (cached) return cached
  }

  let recentQuery = supabase.from('issues').select(
    'id, issue_number, title, status, priority, assignee:profiles!issues_assignee_id_fkey(full_name, avatar_url)',
  ).eq('project_id', projectId)
  if (lifecycle === 'active') recentQuery = recentQuery.neq('status', 'DONE')
  if (lifecycle === 'completed') recentQuery = recentQuery.eq('status', 'DONE')
  const [statsRes, issuesRes, personalTasks, unassignedRes] = await Promise.all([
    supabase
      .from('v_project_dashboard_stats')
      .select('*')
      .eq('project_id', projectId)
      .maybeSingle(),
    recentQuery.order('updated_at', { ascending: false }).limit(4),
    fetchMyTasksData(projectId, userId, 'mine', { forceRefresh: options?.forceRefresh, lifecycle: 'active' }),
    supabase.from('issues').select('id', { count: 'exact', head: true }).eq('project_id', projectId).neq('status', 'DONE').is('assignee_id', null),
  ])

  for (const response of [statsRes, issuesRes, unassignedRes]) {
    if (response.error) throw response.error
  }

  const result: DashboardData = {
    stats: statsRes.data ?? null,
    recentIssues: (issuesRes.data as unknown as DashboardRecentIssue[]) ?? [],
    myTasks: personalTasks,
    unassignedCount: unassignedRes.count ?? 0,
  }

  queryCache.set(cacheKey, result, options?.ttlMs ?? DEFAULT_TTL_MS, scopeVersion)
  return result
}

// ---------------------------------------------------------------------------
// 2. Issues Cache, Fetcher & Prefetcher
// ---------------------------------------------------------------------------

export type IssueListItem = Pick<
  Issue,
  'id' | 'issue_number' | 'title' | 'priority' | 'status' | 'created_at' | 'updated_at' | 'reporter_id' | 'assignee_id'
> & IssueDeadlines & {
  assignee: { full_name: string | null; avatar_url: string | null } | null
  reporter: { full_name: string | null } | null
}

export type IssueQueryParams = {
  page?: number
  pageSize?: number
  statusFilter?: IssueStatus | ''
  priorityFilter?: IssuePriority | ''
  assigneeFilter?: string
  search?: string
  deadlineFilter?: DeadlineFilter
  sortBy?: DeadlineSort
  lifecycle?: IssueLifecycle
}

export type IssuesResponse = {
  issues: IssueListItem[]
  totalCount: number
}

export async function fetchIssuesData(
  projectId: string,
  params: IssueQueryParams = {},
  options?: { forceRefresh?: boolean; ttlMs?: number },
): Promise<IssuesResponse> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? 10
  const normalizedParams = {
    page,
    pageSize,
    lifecycle: params.lifecycle ?? 'active',
    statusFilter: params.statusFilter || '',
    priorityFilter: params.priorityFilter || '',
    assigneeFilter: params.assigneeFilter || '',
    search: params.search?.trim() || '',
    deadlineFilter: params.deadlineFilter || '',
    sortBy: params.sortBy || (params.deadlineFilter === 'upcoming' ? 'next' : 'newest'),
  }

  const scopeVersion = queryCache.scopeVersion
  const cacheKey = `issues:${projectId}:${JSON.stringify(normalizedParams)}`

  if (!options?.forceRefresh) {
    const cached = queryCache.get<IssuesResponse>(cacheKey)
    if (cached) return cached
  }

  let query = supabase
    .from('v_issue_deadlines')
    .select(
      '*, assignee:profiles!issues_assignee_id_fkey(full_name, avatar_url), reporter:profiles!issues_reporter_id_fkey(full_name)',
      { count: 'exact' },
    )
    .eq('project_id', projectId)

  if (normalizedParams.lifecycle === 'active') query = query.neq('status', 'DONE')
  if (normalizedParams.lifecycle === 'completed') query = query.eq('status', 'DONE')
  if (normalizedParams.statusFilter) {
    query = query.eq('status', normalizedParams.statusFilter as IssueStatus)
  }
  if (normalizedParams.priorityFilter) {
    query = query.eq('priority', normalizedParams.priorityFilter as IssuePriority)
  }
  if (normalizedParams.assigneeFilter) {
    query = normalizedParams.assigneeFilter === 'unassigned' ? query.is('assignee_id', null) : query.eq('assignee_id', normalizedParams.assigneeFilter)
  }
  if (normalizedParams.search) {
    query = query.ilike('title', `%${normalizedParams.search}%`)
  }
  if (normalizedParams.deadlineFilter === 'overdue') query = query.eq('is_overdue', true)
  if (normalizedParams.deadlineFilter === 'missed') query = query.eq('has_missed_target', true).neq('status', 'DONE')
  if (normalizedParams.deadlineFilter === 'upcoming') query = query.eq('is_due_soon', true)
  if (normalizedParams.lifecycle === 'completed') query = query.order('updated_at', { ascending: false })
  else if (normalizedParams.sortBy === 'deadline') query = query.order('resolution_sort_date', { ascending: true, nullsFirst: false })
  if (normalizedParams.sortBy === 'next') query = query.order('next_deadline_at', { ascending: true, nullsFirst: false })

  const { data, count, error } = await query
    .order('issue_number', { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1)

  if (error) throw error

  const result: IssuesResponse = {
    issues: (data as unknown as IssueListItem[]) ?? [],
    totalCount: count ?? 0,
  }

  queryCache.set(cacheKey, result, options?.ttlMs ?? DEFAULT_TTL_MS, scopeVersion)
  return result
}

export function prefetchIssuesData(projectId: string): void {
  if (!projectId) return
  fetchIssuesData(projectId, { page: 1, pageSize: 10 }).catch(() => {})
}

// ---------------------------------------------------------------------------
// 3. My Tasks Cache, Fetcher & Prefetcher
// ---------------------------------------------------------------------------

export type MyTasksItem = IssueDeadlines & Pick<
  Issue,
  | 'id'
  | 'issue_number'
  | 'title'
  | 'priority'
  | 'status'
  | 'updated_at'
  | 'created_at'
  | 'assignee_id'
  | 'reporter_id'
>

export async function fetchMyTasksData(
  projectId: string,
  userId: string,
  tab: 'mine' | 'assigned' | 'reported',
  options?: { forceRefresh?: boolean; ttlMs?: number; lifecycle?: IssueLifecycle },
): Promise<MyTasksItem[]> {
  const scopeVersion = queryCache.scopeVersion
  const lifecycle = options?.lifecycle ?? 'active'
  const cacheKey = `mytasks:${projectId}:${userId}:${tab}:${lifecycle}`

  if (!options?.forceRefresh) {
    const cached = queryCache.get<MyTasksItem[]>(cacheKey)
    if (cached) return cached
  }

  let query = supabase
    .from('v_issue_deadlines')
    .select('*')
    .eq('project_id', projectId)

  if (tab === 'assigned') {
    query = query.eq('assignee_id', userId)
  } else if (tab === 'reported') {
    query = query.eq('reporter_id', userId)
  } else {
    query = query.or(`assignee_id.eq.${userId},reporter_id.eq.${userId}`)
  }
  if (lifecycle === 'active') query = query.neq('status', 'DONE')
  if (lifecycle === 'completed') query = query.eq('status', 'DONE')

  // Read the selected scope in batches so personal group totals are not silently
  // truncated by the API row limit. Completed history is fetched only on request.
  const result: MyTasksItem[] = []
  const batchSize = 500
  query = query.order('updated_at', { ascending: false }).order('id', { ascending: true })
  for (let offset = 0; ; offset += batchSize) {
    const { data, error } = await query.range(offset, offset + batchSize - 1)
    if (error) throw error
    const rows = (data as MyTasksItem[]) ?? []
    result.push(...rows)
    if (rows.length < batchSize) break
  }

  queryCache.set(cacheKey, result, options?.ttlMs ?? DEFAULT_TTL_MS, scopeVersion)
  return result
}

export function prefetchMyTasksData(projectId: string, userId: string): void {
  if (!projectId || !userId) return
  fetchMyTasksData(projectId, userId, 'mine').catch(() => {})
  fetchMyTasksData(projectId, userId, 'assigned').catch(() => {})
  fetchMyTasksData(projectId, userId, 'reported').catch(() => {})
}

// ---------------------------------------------------------------------------
// 4. Members Cache, Fetcher & Prefetcher
// ---------------------------------------------------------------------------

export type MemberListItem = {
  user_id: string
  role: ProjectRole
  full_name: string | null
  email: string
  avatar_url: string | null
  assigned_issues: number
}

export type MembersResponse = {
  members: MemberListItem[]
  pendingInvitations: ProjectInvitation[]
}

export async function fetchMembersData(
  projectId: string,
  options?: { forceRefresh?: boolean; ttlMs?: number },
): Promise<MembersResponse> {
  const scopeVersion = queryCache.scopeVersion
  const cacheKey = `members:${projectId}`

  if (!options?.forceRefresh) {
    const cached = queryCache.get<MembersResponse>(cacheKey)
    if (cached) return cached
  }

  const [membersRes, statsRes, invitationsRes] = await Promise.all([
    supabase
      .from('project_members')
      .select('user_id, role, profiles(full_name, email, avatar_url)')
      .eq('project_id', projectId),
    supabase
      .from('v_member_stats')
      .select('user_id, assigned_issues, completed_issues')
      .eq('project_id', projectId),
    supabase
      .from('project_invitations')
      .select('*')
      .eq('project_id', projectId)
      .eq('status', 'PENDING')
      .order('created_at', { ascending: false }),
  ])

  for (const response of [membersRes, statsRes, invitationsRes]) {
    if (response.error) throw response.error
  }

  const statsByUser = new Map(
    (statsRes.data ?? []).map((s) => [s.user_id, Math.max(0, s.assigned_issues - s.completed_issues)]),
  )

  const rows: MemberListItem[] = (membersRes.data ?? []).map((m) => {
    const p = (
      m as unknown as {
        profiles: { full_name: string | null; email: string; avatar_url: string | null }
      }
    ).profiles
    return {
      user_id: m.user_id,
      role: m.role,
      full_name: p?.full_name ?? null,
      email: p?.email ?? '',
      avatar_url: p?.avatar_url ?? null,
      assigned_issues: statsByUser.get(m.user_id) ?? 0,
    }
  })

  const result: MembersResponse = {
    members: rows,
    pendingInvitations: (invitationsRes.data as ProjectInvitation[]) ?? [],
  }

  queryCache.set(cacheKey, result, options?.ttlMs ?? DEFAULT_TTL_MS, scopeVersion)
  return result
}

export function prefetchMembersData(projectId: string): void {
  if (!projectId) return
  fetchMembersData(projectId).catch(() => {})
}

// ---------------------------------------------------------------------------
// 5. Notifications Cache, Fetcher & Prefetcher
// ---------------------------------------------------------------------------

export type EnrichedNotificationItem = RichNotificationItem

export async function fetchNotificationsData(
  userId: string,
  options?: { forceRefresh?: boolean; ttlMs?: number },
): Promise<EnrichedNotificationItem[]> {
  const scopeVersion = queryCache.scopeVersion
  const cacheKey = `notifications:${userId}`

  if (!options?.forceRefresh) {
    const cached = queryCache.get<EnrichedNotificationItem[]>(cacheKey)
    if (cached) return cached
  }

  const { data, error } = await supabase
    .from('notifications')
    .select(
      '*, actor:profiles!notifications_actor_id_fkey(full_name, avatar_url), project:projects!notifications_project_id_fkey(name, key), issue:issues!notifications_issue_id_fkey(id, issue_number, title, status, priority, assignee_id, reporter_id, resolve_by, deadline_mode)',
    )
    .eq('recipient_id', userId)
    .order('created_at', { ascending: false })
    .limit(100)

  if (error) throw error
  const result = ((data as unknown as EnrichedNotificationItem[]) ?? []).map((item) => ({
    ...item,
    latestQa: null as NotificationQaContext | null,
  }))

  // Batch-enrich QA_FAILED / QA_PASSED notifications with their latest verification note / failure reason
  const qaIssueIds = Array.from(
    new Set(
      result
        .filter((n) => (n.type === 'QA_FAILED' || n.type === 'QA_PASSED') && n.issue_id)
        .map((n) => n.issue_id as string),
    ),
  ).slice(0, 40)

  if (qaIssueIds.length > 0) {
    try {
      const { data: qaRows } = await supabase
        .from('qa_verifications')
        .select('issue_id, result, failure_reason, comment, verified_at')
        .in('issue_id', qaIssueIds)
        .order('verified_at', { ascending: false })
        .limit(Math.max(qaIssueIds.length * 3, 20))

      if (qaRows && qaRows.length > 0) {
        const qaByIssueAndResult = new Map<string, NotificationQaContext>()
        for (const row of qaRows) {
          const compositeKey = `${row.issue_id}:${row.result}`
          if (!qaByIssueAndResult.has(compositeKey)) {
            qaByIssueAndResult.set(compositeKey, {
              result: row.result,
              failure_reason: row.failure_reason,
              comment: row.comment,
              verified_at: row.verified_at,
            })
          }
        }
        for (const item of result) {
          if (!item.issue_id) continue
          if (item.type === 'QA_FAILED') {
            item.latestQa = qaByIssueAndResult.get(`${item.issue_id}:FAILED`) ?? null
          } else if (item.type === 'QA_PASSED') {
            item.latestQa = qaByIssueAndResult.get(`${item.issue_id}:PASSED`) ?? null
          }
        }
      }
    } catch {
      // Optional enrichment must never break notifications loading
    }
  }

  queryCache.set(cacheKey, result, options?.ttlMs ?? DEFAULT_TTL_MS, scopeVersion)
  return result
}

export async function fetchLiveRemindersData(
  userId: string,
  userEmail: string | null | undefined,
  projects: readonly Pick<Project, 'id' | 'key' | 'name'>[],
  getRole: (projectId: string) => ProjectRole | null,
  options?: { forceRefresh?: boolean; ttlMs?: number },
): Promise<LiveRemindersBundle> {
  const scopeVersion = queryCache.scopeVersion
  const cacheKey = `live_reminders:${userId}`

  if (!options?.forceRefresh) {
    const cached = queryCache.get<LiveRemindersBundle>(cacheKey)
    if (cached) return cached
  }

  const projectById = new Map(projects.map((p) => [p.id, p]))
  const activeProjectIds = projects.map((p) => p.id)
  const reviewerProjectIds = projects
    .filter((p) => {
      const role = getRole(p.id)
      return role === 'OWNER' || role === 'QA'
    })
    .map((p) => p.id)

  const deadlinesPromise =
    activeProjectIds.length > 0
      ? supabase
          .from('v_issue_deadlines')
          .select(
            'id, project_id, issue_number, title, priority, status, assignee_id, reporter_id, resolve_by, start_by, ready_for_qa_by, qa_decision_by, deadline_mode, resolve_time, start_time, ready_for_qa_time, qa_decision_time, resolve_cutoff_at, start_cutoff_at, ready_for_qa_cutoff_at, qa_decision_cutoff_at, start_timezone, ready_for_qa_timezone, qa_decision_timezone, resolve_timezone, deadline_timezone, work_cycle, work_started_at, ready_for_qa_at, qa_decided_at, completed_at, is_overdue, has_missed_target, is_due_soon, next_deadline_at',
          )
          .in('project_id', activeProjectIds)
          .neq('status', 'DONE')
          .neq('deadline_mode', 'none')
          .or(`assignee_id.eq.${userId},reporter_id.eq.${userId}`)
          .limit(40)
      : Promise.resolve({ data: [], error: null })

  const findingsPromise =
    reviewerProjectIds.length > 0
      ? supabase
          .from('ai_findings')
          .select('id, project_id, title, created_at')
          .in('project_id', reviewerProjectIds)
          .eq('status', 'PENDING')
          .order('created_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [], error: null })

  const invitesPromise = userEmail
    ? supabase
        .from('project_invitations')
        .select('id', { count: 'exact', head: true })
        .eq('email', userEmail.toLowerCase())
        .eq('status', 'PENDING')
    : Promise.resolve({ count: 0, error: null })

  const [deadlinesRes, findingsRes, invitesRes] = await Promise.all([
    deadlinesPromise,
    findingsPromise,
    invitesPromise,
  ])

  const deadlineRows: DeadlineAlertRow[] = ((deadlinesRes.data ?? []) as unknown as Omit<DeadlineAlertRow, 'project'>[]).map(
    (row) => {
      const proj = projectById.get(row.project_id)
      return {
        ...row,
        project: proj ? { id: proj.id, key: proj.key, name: proj.name } : null,
      }
    },
  )

  const deadlineAlerts = buildDeadlineAlerts(deadlineRows, userId, getRole)

  const findingsByProject = new Map<string, PendingAiFindingAlert>()
  for (const row of findingsRes.data ?? []) {
    const proj = projectById.get(row.project_id)
    if (!proj) continue
    const existing = findingsByProject.get(row.project_id)
    if (!existing) {
      findingsByProject.set(row.project_id, {
        projectId: proj.id,
        projectKey: proj.key,
        projectName: proj.name,
        count: 1,
        latestTitle: row.title,
        latestCreatedAt: row.created_at,
      })
    } else {
      existing.count += 1
    }
  }

  const bundle: LiveRemindersBundle = {
    deadlineAlerts,
    pendingFindings: Array.from(findingsByProject.values()),
    pendingInvitesCount: invitesRes.count ?? 0,
  }

  queryCache.set(cacheKey, bundle, options?.ttlMs ?? DEFAULT_TTL_MS, scopeVersion)
  return bundle
}

export function prefetchNotificationsData(userId: string): void {
  if (!userId) return
  fetchNotificationsData(userId).catch(() => {})
}

// ---------------------------------------------------------------------------
// 6. Project Settings Cache, Fetcher & Prefetcher
// ---------------------------------------------------------------------------

export type ProjectSettingsMember = {
  user_id: string
  role: ProjectRole
  full_name: string | null
  avatar_url: string | null
  email: string
}

export async function fetchProjectSettingsData(
  projectId: string,
  options?: { forceRefresh?: boolean; ttlMs?: number },
): Promise<ProjectSettingsMember[]> {
  const scopeVersion = queryCache.scopeVersion
  const cacheKey = `project_settings:${projectId}`

  if (!options?.forceRefresh) {
    const cached = queryCache.get<ProjectSettingsMember[]>(cacheKey)
    if (cached) return cached
  }

  const { data, error } = await supabase
    .from('project_members')
    .select('user_id, role, profiles(full_name, avatar_url, email)')
    .eq('project_id', projectId)

  if (error) throw error
  const rows: ProjectSettingsMember[] = (data ?? []).map((d: any) => ({
    user_id: d.user_id,
    role: d.role,
    full_name: d.profiles?.full_name ?? null,
    avatar_url: d.profiles?.avatar_url ?? null,
    email: d.profiles?.email ?? '',
  }))

  queryCache.set(cacheKey, rows, options?.ttlMs ?? DEFAULT_TTL_MS, scopeVersion)
  return rows
}

export function prefetchProjectSettingsData(projectId: string): void {
  if (!projectId) return
  fetchProjectSettingsData(projectId).catch(() => {})
}

// ---------------------------------------------------------------------------
// 7. Account Settings Cache, Fetcher & Prefetcher
// ---------------------------------------------------------------------------

export async function fetchNotificationPreferences(
  userId: string,
  options?: { forceRefresh?: boolean; ttlMs?: number },
): Promise<NotificationPreferences | null> {
  const scopeVersion = queryCache.scopeVersion
  const cacheKey = `account_preferences:${userId}`

  if (!options?.forceRefresh) {
    const cached = queryCache.get<NotificationPreferences>(cacheKey)
    if (cached) return cached
  }

  const { data, error } = await supabase
    .from('notification_preferences')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) throw error
  if (data) {
    queryCache.set(cacheKey, data, options?.ttlMs ?? DEFAULT_TTL_MS, scopeVersion)
  }
  return data
}

export function prefetchAccountSettingsData(userId: string): void {
  if (!userId) return
  fetchNotificationPreferences(userId).catch(() => {})
}
