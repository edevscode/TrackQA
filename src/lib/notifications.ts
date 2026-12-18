import type {
  DeadlineMode,
  IssueDeadlines,
  IssuePriority,
  IssueStatus,
  Notification,
  NotificationType,
  ProjectRole,
  QaResult,
} from './database.types.ts'
import { deadlineLabel, deadlineMode, deadlineState, formatSavedDeadline } from './deadlines.ts'
import { issueStatusLabel, nextActionHint, type NextActionHint } from './issueWork.ts'

export interface NotificationQaContext {
  result: QaResult
  failure_reason: string | null
  comment: string | null
  verified_at: string
}

export interface NotificationIssueContext {
  id: string
  issue_number: number
  title: string
  status: IssueStatus
  priority: IssuePriority
  assignee_id: string | null
  reporter_id: string | null
  resolve_by: string | null
  deadline_mode: DeadlineMode
}

export type RichNotificationItem = Notification & {
  actor: { full_name: string | null; avatar_url: string | null } | null
  project: { name: string; key: string } | null
  issue: NotificationIssueContext | null
  latestQa?: NotificationQaContext | null
}

export type NotificationBadgeTone = 'primary' | 'amber' | 'emerald' | 'rose' | 'neutral'

export interface NotificationPresentation {
  actorName: string
  badgeLabel: string
  badgeTone: NotificationBadgeTone
  headline: string
  contextLabel: 'Failure reason' | 'QA note' | 'Comment' | 'Details' | null
  contextExcerpt: string | null
  secondaryNote: string | null
  issueCode: string | null
  issueTitle: string | null
  issueStatusLabel: string | null
  priority: IssuePriority | null
  projectKey: string | null
  projectName: string | null
  actionHint: NextActionHint | null
  needsAction: boolean
  ctaLabel: string | null
  ctaPath: string | null
}

export type DeadlineAlertSeverity = 'overdue' | 'missed_stage' | 'due_soon'

export interface DeadlineAlertRow extends IssueDeadlines {
  id: string
  project_id: string
  issue_number: number
  title: string
  priority: IssuePriority
  status: IssueStatus
  assignee_id: string | null
  reporter_id: string | null
  is_overdue: boolean
  has_missed_target: boolean
  is_due_soon: boolean
  next_deadline_at: string | null
  project: { id: string; key: string; name: string } | null
}

export interface DeadlineAlertItem {
  id: string
  issueId: string
  issueCode: string
  title: string
  priority: IssuePriority
  status: IssueStatus
  statusLabel: string
  projectId: string
  projectKey: string | null
  projectName: string | null
  severity: DeadlineAlertSeverity
  severityLabel: string
  detail: string
  actionHint: NextActionHint
  ctaLabel: string
  ctaPath: string
  sortCutoff: number
}

export interface PendingAiFindingAlert {
  projectId: string
  projectKey: string
  projectName: string
  count: number
  latestTitle: string | null
  latestCreatedAt: string | null
}

export interface LiveRemindersBundle {
  deadlineAlerts: DeadlineAlertItem[]
  pendingFindings: PendingAiFindingAlert[]
  pendingInvitesCount: number
}

export type NotificationTab = 'attention' | 'all' | 'unread'

export interface NotificationThread {
  key: string
  sourceType: 'ISSUE' | 'INVITATION' | 'AI_FINDING' | 'TEAM' | 'PROJECT' | 'GENERAL'
  projectId: string | null
  projectKey: string | null
  projectName: string | null
  issueId: string | null
  issueCode: string | null
  sourceTitle: string
  unreadCount: number
  needsAction: boolean
  latestNotification: RichNotificationItem
  latestPresentation: NotificationPresentation
  notifications: RichNotificationItem[]
}

const MAX_EXCERPT_LEN = 220

function cleanText(
  value: string | null | undefined,
  maxLen = MAX_EXCERPT_LEN,
  preserveNewlines = false,
): string | null {
  if (typeof value !== 'string') return null
  const normalized = preserveNewlines
    ? value
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    : value.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  if (normalized.length <= maxLen) return normalized
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`
}

function isDuplicateOfTitle(message: string | null, issueTitle: string | null): boolean {
  if (!message || !issueTitle) return false
  return message.trim().toLowerCase() === issueTitle.trim().toLowerCase()
}

export function formatRelativeTime(iso: string, nowMs = Date.now()): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diffMs = Math.max(0, nowMs - ts)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(ts))
}

function badgeMeta(type: NotificationType): { label: string; tone: NotificationBadgeTone } {
  switch (type) {
    case 'ISSUE_ASSIGNED':
      return { label: 'Assigned', tone: 'primary' }
    case 'READY_FOR_TESTING':
      return { label: 'Ready for QA', tone: 'amber' }
    case 'QA_PASSED':
      return { label: 'QA Passed', tone: 'emerald' }
    case 'QA_FAILED':
      return { label: 'QA Failed', tone: 'rose' }
    case 'ISSUE_DONE':
      return { label: 'Closed', tone: 'neutral' }
    case 'COMMENT_ADDED':
      return { label: 'Comment', tone: 'neutral' }
    case 'INVITATION':
      return { label: 'Invitation', tone: 'primary' }
    case 'AI_FINDING_SUBMITTED':
      return { label: 'AI Finding', tone: 'primary' }
    case 'MEMBER_JOINED':
      return { label: 'Member Joined', tone: 'emerald' }
    case 'ROLE_CHANGED':
      return { label: 'Role Updated', tone: 'amber' }
    case 'INVITATION_DECLINED':
      return { label: 'Invite Declined', tone: 'neutral' }
  }
}

function ctaForAction(actionHint: NextActionHint | null, type: NotificationType): string {
  if (type === 'INVITATION') return 'Review invitation'
  if (type === 'AI_FINDING_SUBMITTED') return 'Review findings'
  if (type === 'MEMBER_JOINED' || type === 'ROLE_CHANGED' || type === 'INVITATION_DECLINED') {
    return 'View members'
  }
  if (!actionHint) return 'Open issue'
  switch (actionHint.label) {
    case 'Fix QA failure':
      return 'Fix & rework'
    case 'Verify in QA':
      return 'Verify in QA'
    case 'Close ticket':
      return 'Review & close'
    case 'Start dev':
      return 'Start work'
    case 'Submit for QA':
      return 'Update progress'
    case 'Assign developer':
      return 'Assign developer'
    default:
      return 'Open issue'
  }
}

/**
 * Turns a raw notification row into a contextual, human-readable alert that
 * explains what happened, why it matters, and what action (if any) the user
 * should take next — eliminating repeated issue titles.
 */
export function describeNotification(
  notif: RichNotificationItem,
  userId: string | null | undefined,
  role: ProjectRole | null,
  options?: { fullContext?: boolean },
): NotificationPresentation {
  const actorName =
    notif.actor?.full_name?.trim() ||
    (notif.type === 'AI_FINDING_SUBMITTED' ? 'AI Assistant' : 'System')
  const badge = badgeMeta(notif.type)
  const projectKey = notif.project?.key ?? null
  const projectName = notif.project?.name ?? null
  const issue = notif.issue
  const issueCode = issue
    ? projectKey
      ? `${projectKey}-${issue.issue_number}`
      : `#${issue.issue_number}`
    : null
  const issueTitle = issue?.title ?? null
  const statusLabel = issue ? issueStatusLabel(issue.status) : null
  const actionHint = issue && userId ? nextActionHint(issue, userId, role) : null

  const fullContext = Boolean(options?.fullContext)
  const maxLen = fullContext ? 2000 : MAX_EXCERPT_LEN
  const cleanMessage = cleanText(notif.message, maxLen, fullContext)
  const nonDuplicateMessage = isDuplicateOfTitle(cleanMessage, issueTitle) ? null : cleanMessage

  let headline = cleanText(notif.title, 180) ?? 'Project update'
  let contextLabel: NotificationPresentation['contextLabel'] = null
  let contextExcerpt: string | null = null
  let secondaryNote: string | null = null

  switch (notif.type) {
    case 'ISSUE_ASSIGNED':
      headline = 'assigned this issue to you'
      if (nonDuplicateMessage) {
        contextLabel = 'Details'
        contextExcerpt = nonDuplicateMessage
      }
      break
    case 'READY_FOR_TESTING':
      headline = 'submitted a fix for QA verification'
      if (nonDuplicateMessage) {
        contextLabel = 'Details'
        contextExcerpt = nonDuplicateMessage
      }
      break
    case 'QA_FAILED': {
      headline = 'marked QA as failed — rework required'
      const reason = cleanText(
        notif.latestQa?.result === 'FAILED' ? notif.latestQa.failure_reason : null,
        maxLen,
        fullContext,
      )
      const qaNote = cleanText(
        notif.latestQa?.result === 'FAILED' ? notif.latestQa.comment : null,
        maxLen,
        fullContext,
      )
      if (reason) {
        contextLabel = 'Failure reason'
        contextExcerpt = reason
        if (fullContext && qaNote && qaNote.toLowerCase() !== reason.toLowerCase()) {
          secondaryNote = qaNote
        }
      } else if (qaNote) {
        contextLabel = 'QA note'
        contextExcerpt = qaNote
      } else if (nonDuplicateMessage) {
        contextLabel = 'Details'
        contextExcerpt = nonDuplicateMessage
      }
      break
    }
    case 'QA_PASSED': {
      headline = 'verified and passed QA'
      const qaNote = cleanText(
        notif.latestQa?.result === 'PASSED' ? notif.latestQa.comment : null,
        maxLen,
        fullContext,
      )
      if (qaNote) {
        contextLabel = 'QA note'
        contextExcerpt = qaNote
      } else if (nonDuplicateMessage) {
        contextLabel = 'Details'
        contextExcerpt = nonDuplicateMessage
      }
      break
    }
    case 'ISSUE_DONE':
      headline = 'closed this ticket'
      if (nonDuplicateMessage) {
        contextLabel = 'Details'
        contextExcerpt = nonDuplicateMessage
      }
      break
    case 'COMMENT_ADDED':
      headline = 'commented on this issue'
      if (cleanMessage) {
        contextLabel = 'Comment'
        contextExcerpt = cleanMessage
      }
      break
    case 'INVITATION':
      headline = projectName ? `invited you to join ${projectName}` : 'sent you a project invitation'
      if (cleanMessage && cleanMessage.toLowerCase() !== headline.toLowerCase()) {
        contextLabel = 'Details'
        contextExcerpt = cleanMessage
      }
      break
    case 'AI_FINDING_SUBMITTED':
      headline = 'submitted a new AI finding awaiting human review'
      if (cleanMessage) {
        contextLabel = 'Details'
        contextExcerpt = cleanMessage
      }
      break
    case 'MEMBER_JOINED':
      headline = projectName ? `joined ${projectName}` : 'joined your project'
      if (cleanMessage) {
        contextLabel = 'Details'
        contextExcerpt = cleanMessage
      }
      break
    case 'ROLE_CHANGED':
      headline = projectName ? `updated your role in ${projectName}` : 'updated your project role'
      if (cleanMessage) {
        contextLabel = 'Details'
        contextExcerpt = cleanMessage
      }
      break
    case 'INVITATION_DECLINED':
      headline = projectName ? `declined an invitation to ${projectName}` : 'declined a project invitation'
      if (cleanMessage) {
        contextLabel = 'Details'
        contextExcerpt = cleanMessage
      }
      break
  }

  const issueActiveAndActionable = Boolean(
    issue && issue.status !== 'DONE' && actionHint && (actionHint.tone === 'urgent' || actionHint.tone === 'action'),
  )
  const needsAction =
    notif.type === 'INVITATION' || notif.type === 'AI_FINDING_SUBMITTED'
      ? !notif.is_read
      : issueActiveAndActionable || (!notif.is_read && notif.type === 'COMMENT_ADDED')

  const ctaPath =
    notif.type === 'INVITATION'
      ? '/projects/join'
      : notif.type === 'AI_FINDING_SUBMITTED'
        ? '/ai-findings'
        : notif.type === 'MEMBER_JOINED' ||
            notif.type === 'ROLE_CHANGED' ||
            notif.type === 'INVITATION_DECLINED'
          ? '/members'
          : notif.issue_id
            ? `/issues/${notif.issue_id}`
            : null
  const ctaLabel = ctaPath ? ctaForAction(actionHint, notif.type) : null

  return {
    actorName,
    badgeLabel: badge.label,
    badgeTone: badge.tone,
    headline,
    contextLabel,
    contextExcerpt,
    secondaryNote,
    issueCode,
    issueTitle,
    issueStatusLabel: statusLabel,
    priority: issue?.priority ?? null,
    projectKey,
    projectName,
    actionHint,
    needsAction,
    ctaLabel,
    ctaPath,
  }
}

export function buildNotificationThreads(
  notifications: readonly RichNotificationItem[],
  userId: string | null | undefined,
  getRole: (projectId: string) => ProjectRole | null,
): NotificationThread[] {
  const map = new Map<string, NotificationThread>()

  for (const notif of notifications) {
    const role = notif.project_id ? getRole(notif.project_id) : null
    const presentation = describeNotification(notif, userId, role)
    const projectKey = notif.project?.key ?? null
    const projectName = notif.project?.name ?? null

    let key: string
    let sourceType: NotificationThread['sourceType']
    let sourceTitle: string

    if (notif.issue_id && notif.issue) {
      key = `issue:${notif.issue_id}`
      sourceType = 'ISSUE'
      sourceTitle = notif.issue.title
    } else if (notif.type === 'INVITATION') {
      key = `invitation:${notif.project_id || notif.id}`
      sourceType = 'INVITATION'
      sourceTitle = projectName ? `Invitation to ${projectName}` : 'Project invitation'
    } else if (notif.type === 'AI_FINDING_SUBMITTED') {
      key = `ai:${notif.project_id || notif.id}`
      sourceType = 'AI_FINDING'
      sourceTitle = projectName ? `AI Findings · ${projectName}` : 'AI Findings review queue'
    } else if (
      notif.type === 'MEMBER_JOINED' ||
      notif.type === 'ROLE_CHANGED' ||
      notif.type === 'INVITATION_DECLINED'
    ) {
      key = `team:${notif.project_id || 'global'}:${notif.id}`
      sourceType = 'TEAM'
      sourceTitle = projectName ? `Team access · ${projectName}` : notif.title
    } else if (notif.project_id && projectName) {
      key = `project:${notif.project_id}`
      sourceType = 'PROJECT'
      sourceTitle = projectName
    } else {
      key = `general:${notif.id}`
      sourceType = 'GENERAL'
      sourceTitle = notif.title
    }

    const existing = map.get(key)
    if (!existing) {
      map.set(key, {
        key,
        sourceType,
        projectId: notif.project_id,
        projectKey,
        projectName,
        issueId: notif.issue_id,
        issueCode: presentation.issueCode,
        sourceTitle,
        unreadCount: notif.is_read ? 0 : 1,
        needsAction: presentation.needsAction,
        latestNotification: notif,
        latestPresentation: presentation,
        notifications: [notif],
      })
      continue
    }

    existing.notifications.push(notif)
    if (!notif.is_read) existing.unreadCount += 1
    if (presentation.needsAction) existing.needsAction = true
    if (Date.parse(notif.created_at) > Date.parse(existing.latestNotification.created_at)) {
      existing.latestNotification = notif
      existing.latestPresentation = presentation
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => Date.parse(b.latestNotification.created_at) - Date.parse(a.latestNotification.created_at),
  )
}

export function filterNotificationThreads(
  threads: readonly NotificationThread[],
  tab: NotificationTab,
  projectIdFilter: string | null,
): NotificationThread[] {
  return threads.filter((thread) => {
    if (projectIdFilter && thread.projectId !== projectIdFilter) return false
    if (tab === 'unread') return thread.unreadCount > 0
    if (tab === 'attention') return thread.needsAction || thread.unreadCount > 0
    return true
  })
}

const severityRank: Record<DeadlineAlertSeverity, number> = {
  overdue: 0,
  missed_stage: 1,
  due_soon: 2,
}

export function buildDeadlineAlerts(
  rows: readonly DeadlineAlertRow[],
  userId: string,
  getRole: (projectId: string) => ProjectRole | null,
  now = new Date(),
  timezone?: string,
): DeadlineAlertItem[] {
  const items: DeadlineAlertItem[] = []

  for (const row of rows) {
    if (row.status === 'DONE') continue
    const state = deadlineState(row, now)
    const isOverdue = state.overdue || row.is_overdue
    const isMissedStage = !isOverdue && (state.missedStage || row.has_missed_target)
    const isDueSoon = !isOverdue && !isMissedStage && (state.dueSoon || row.is_due_soon)
    if (!isOverdue && !isMissedStage && !isDueSoon) continue

    const role = getRole(row.project_id)
    const actionHint = nextActionHint(row, userId, role)
    const projectKey = row.project?.key ?? null
    const projectName = row.project?.name ?? null
    const issueCode = projectKey ? `${projectKey}-${row.issue_number}` : `#${row.issue_number}`
    const mode = deadlineMode(row)

    let severity: DeadlineAlertSeverity
    let severityLabel: string
    let detail: string

    if (isOverdue) {
      severity = 'overdue'
      severityLabel = 'Overdue'
      const dueText = row.resolve_by ? formatSavedDeadline(row, 'resolve_by', timezone) : 'Resolution target passed'
      detail = `${deadlineLabel('resolve_by', mode)} ${dueText}`
    } else if (isMissedStage) {
      severity = 'missed_stage'
      severityLabel = 'Missed stage target'
      const missedTarget = state.targets.find((t) => t.key !== 'resolve_by' && t.late)
      detail = missedTarget
        ? `${deadlineLabel(missedTarget.key, mode)} ${formatSavedDeadline(row, missedTarget.key, timezone)}`
        : 'A milestone target has passed'
    } else {
      severity = 'due_soon'
      severityLabel = 'Due soon'
      const key = state.nextKey ?? 'resolve_by'
      detail = `${deadlineLabel(key, mode)} ${formatSavedDeadline(row, key, timezone)}`
    }

    const sortCutoff =
      state.nextCutoff ??
      (row.next_deadline_at ? Date.parse(row.next_deadline_at) : Number.MAX_SAFE_INTEGER)

    items.push({
      id: `deadline:${row.id}`,
      issueId: row.id,
      issueCode,
      title: row.title,
      priority: row.priority,
      status: row.status,
      statusLabel: issueStatusLabel(row.status),
      projectId: row.project_id,
      projectKey,
      projectName,
      severity,
      severityLabel,
      detail,
      actionHint,
      ctaLabel: ctaForAction(actionHint, 'ISSUE_ASSIGNED'),
      ctaPath: `/issues/${row.id}`,
      sortCutoff: Number.isFinite(sortCutoff) ? sortCutoff : Number.MAX_SAFE_INTEGER,
    })
  }

  return items.sort((a, b) => {
    const rankDiff = severityRank[a.severity] - severityRank[b.severity]
    if (rankDiff !== 0) return rankDiff
    return a.sortCutoff - b.sortCutoff
  })
}

export function countUrgentLiveReminders(
  reminders: LiveRemindersBundle,
  projectIdFilter: string | null = null,
): number {
  const deadlines = projectIdFilter
    ? reminders.deadlineAlerts.filter((item) => item.projectId === projectIdFilter)
    : reminders.deadlineAlerts
  const findings = projectIdFilter
    ? reminders.pendingFindings.filter((item) => item.projectId === projectIdFilter)
    : reminders.pendingFindings

  const deadlineCount = deadlines.length
  const findingsCount = findings.reduce((sum, item) => sum + item.count, 0)
  // Pending invitations are account-level and always relevant regardless of active project
  return deadlineCount + findingsCount + reminders.pendingInvitesCount
}
