import type { IssueStatus, ProjectDashboardStats, ProjectRole } from './database.types'
import { canDevelopIssues } from './permissions.ts'

export const issueStatusLabels: Readonly<Record<IssueStatus, string>> = Object.freeze({
  OPEN: 'Open', IN_PROGRESS: 'In Progress', FOR_TESTING: 'For Testing',
  PASSED: 'QA Passed', FAILED: 'QA Failed', DONE: 'Closed',
})
export function issueStatusLabel(value: string | null | undefined): string {
  return value && Object.hasOwn(issueStatusLabels, value) ? issueStatusLabels[value as IssueStatus] : value ?? '—'
}

export type IssueLifecycle = 'active' | 'completed' | 'all'
export const lifecycleLabels: Record<IssueLifecycle, string> = { active: 'Active', completed: 'Completed', all: 'All' }
export function issueLifecycle(value: string | null, status?: IssueStatus | ''): IssueLifecycle {
  return value === 'active' || value === 'completed' || value === 'all' ? value : status === 'DONE' ? 'completed' : 'active'
}
export function matchesLifecycle(status: IssueStatus, lifecycle: IssueLifecycle): boolean {
  return lifecycle === 'all' || (lifecycle === 'completed' ? status === 'DONE' : status !== 'DONE')
}

export type WorkGroup = 'action' | 'progress' | 'waiting' | 'completed'
export const workGroups: { key: WorkGroup; label: string; description: string }[] = [
  { key: 'action', label: 'Needs your action', description: 'Ready for you to assign, start, resume, verify, or close.' },
  { key: 'progress', label: 'In progress', description: 'Development work currently assigned to you.' },
  { key: 'waiting', label: 'Waiting', description: 'Related issues awaiting another person or an eligible assignee.' },
  { key: 'completed', label: 'Completed', description: 'Closed issues kept with their evidence and history.' },
]
type Responsibility = { status: IssueStatus; assignee_id: string | null; reporter_id: string | null }
export function workGroup(issue: Responsibility, userId: string, role: ProjectRole | null): WorkGroup {
  if (issue.status === 'DONE') return 'completed'
  const reporter = issue.reporter_id === userId
  const developer = issue.assignee_id === userId && canDevelopIssues(role)
  if (developer && issue.status === 'IN_PROGRESS') return 'progress'
  if ((developer && (issue.status === 'OPEN' || issue.status === 'FAILED'))
    || (reporter && issue.status === 'FOR_TESTING')
    || ((reporter || (developer && role === 'OWNER')) && issue.status === 'PASSED')
    || (reporter && !issue.assignee_id && (issue.status === 'OPEN' || issue.status === 'FAILED'))) return 'action'
  return 'waiting'
}
export function workGroupOrder(issue: Responsibility, userId: string, role: ProjectRole | null): number {
  return workGroups.findIndex((group) => group.key === workGroup(issue, userId, role))
}
export function issueTotals(stats: ProjectDashboardStats | null) {
  const active = (stats?.open_issues ?? 0) + (stats?.in_progress_issues ?? 0)
    + (stats?.for_testing_issues ?? 0) + (stats?.passed_issues ?? 0) + (stats?.failed_issues ?? 0)
  const completed = stats?.done_issues ?? 0
  return { active, completed, all: active + completed }
}

export function completionPercent(stats: ProjectDashboardStats | null): number {
  const { completed, all } = issueTotals(stats)
  return all === 0 ? 0 : Math.round((completed / all) * 100)
}

export type ActionHintTone = 'urgent' | 'action' | 'progress' | 'waiting' | 'done'

export interface NextActionHint {
  label: string
  tone: ActionHintTone
}

/**
 * Returns a plain-language 2–3 word cue telling the current user their exact
 * next move (or waiting/completed status) without having to open the issue.
 */
export function nextActionHint(
  issue: Responsibility,
  userId: string,
  role: ProjectRole | null,
): NextActionHint {
  if (issue.status === 'DONE') {
    return { label: 'Completed', tone: 'done' }
  }
  const reporter = issue.reporter_id === userId
  const developer = issue.assignee_id === userId && canDevelopIssues(role)

  if (issue.status === 'FAILED') {
    if (developer) return { label: 'Fix QA failure', tone: 'urgent' }
    if (reporter && !issue.assignee_id) return { label: 'Assign developer', tone: 'urgent' }
    return { label: 'Waiting for fix', tone: 'waiting' }
  }
  if (issue.status === 'OPEN') {
    if (developer) return { label: 'Start dev', tone: 'action' }
    if (reporter && !issue.assignee_id) return { label: 'Assign developer', tone: 'action' }
    return { label: 'Waiting to start', tone: 'waiting' }
  }
  if (issue.status === 'IN_PROGRESS') {
    if (developer) return { label: 'Submit for QA', tone: 'progress' }
    return { label: 'In development', tone: 'waiting' }
  }
  if (issue.status === 'FOR_TESTING') {
    if (reporter) return { label: 'Verify in QA', tone: 'action' }
    return { label: 'Waiting for QA', tone: 'waiting' }
  }
  // PASSED
  if (reporter || (developer && role === 'OWNER')) {
    return { label: 'Close ticket', tone: 'action' }
  }
  return { label: 'Ready to close', tone: 'waiting' }
}
