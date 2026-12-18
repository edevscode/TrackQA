import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildDeadlineAlerts,
  buildNotificationThreads,
  countUrgentLiveReminders,
  describeNotification,
  filterNotificationThreads,
  formatRelativeTime,
} from '../src/lib/notifications.ts'

const USER_DEV = '11111111-1111-4111-8111-111111111111'
const USER_QA = '22222222-2222-4222-8222-222222222222'
const PROJ_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PROJ_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ISSUE_1 = '33333333-3333-4333-8333-333333333333'
const ISSUE_2 = '44444444-4444-4444-8444-444444444444'

function makeNotification(overrides = {}) {
  return {
    id: 'notif-1',
    recipient_id: USER_DEV,
    actor_id: USER_QA,
    type: 'ISSUE_ASSIGNED',
    title: 'Issue #18 assigned to you',
    message: 'Checkout button freezes on currency switch',
    project_id: PROJ_A,
    issue_id: ISSUE_1,
    is_read: false,
    read_at: null,
    created_at: '2026-12-18T03:30:00Z',
    actor: { full_name: 'Elena Reyes', avatar_url: null },
    project: { name: 'PulsePay Checkout', key: 'PAY' },
    issue: {
      id: ISSUE_1,
      issue_number: 18,
      title: 'Checkout button freezes on currency switch',
      status: 'OPEN',
      priority: 'HIGH',
      assignee_id: USER_DEV,
      reporter_id: USER_QA,
      resolve_by: '2026-12-20',
      deadline_mode: 'single',
    },
    latestQa: null,
    ...overrides,
  }
}

test('describeNotification suppresses duplicate issue titles and surfaces actionable context', () => {
  const assigned = describeNotification(makeNotification(), USER_DEV, 'DEVELOPER')
  assert.equal(assigned.actorName, 'Elena Reyes')
  assert.equal(assigned.headline, 'assigned this issue to you')
  assert.equal(assigned.issueCode, 'PAY-18')
  assert.equal(assigned.contextExcerpt, null)
  assert.equal(assigned.actionHint?.label, 'Start dev')
  assert.equal(assigned.ctaLabel, 'Start work')
  assert.equal(assigned.needsAction, true)

  const qaFailed = describeNotification(
    makeNotification({
      type: 'QA_FAILED',
      issue: {
        ...makeNotification().issue,
        status: 'FAILED',
      },
      latestQa: {
        result: 'FAILED',
        failure_reason: 'VAT still displays USD after switching to PHP on mobile Safari.',
        comment: 'Reproduced twice on staging.',
        verified_at: '2026-12-18T03:29:00Z',
      },
    }),
    USER_DEV,
    'DEVELOPER',
  )
  assert.equal(qaFailed.badgeLabel, 'QA Failed')
  assert.equal(qaFailed.badgeTone, 'rose')
  assert.equal(qaFailed.contextLabel, 'Failure reason')
  assert.equal(qaFailed.contextExcerpt, 'VAT still displays USD after switching to PHP on mobile Safari.')
  assert.equal(qaFailed.actionHint?.label, 'Fix QA failure')
  assert.equal(qaFailed.ctaLabel, 'Fix & rework')
  assert.equal(qaFailed.needsAction, true)

  const qaPassed = describeNotification(
    makeNotification({
      type: 'QA_PASSED',
      recipient_id: USER_QA,
      issue: {
        ...makeNotification().issue,
        status: 'PASSED',
      },
      latestQa: {
        result: 'PASSED',
        failure_reason: null,
        comment: 'Verified cleanly across Chrome and Safari.',
        verified_at: '2026-12-18T03:35:00Z',
      },
    }),
    USER_QA,
    'OWNER',
  )
  assert.equal(qaPassed.contextLabel, 'QA note')
  assert.equal(qaPassed.contextExcerpt, 'Verified cleanly across Chrome and Safari.')
  assert.equal(qaPassed.ctaLabel, 'Review & close')

  const comment = describeNotification(
    makeNotification({
      type: 'COMMENT_ADDED',
      message: 'Please double-check the webhook signature header when retrying.',
    }),
    USER_DEV,
    'DEVELOPER',
  )
  assert.equal(comment.contextLabel, 'Comment')
  assert.equal(comment.contextExcerpt, 'Please double-check the webhook signature header when retrying.')

  const invite = describeNotification(
    makeNotification({
      type: 'INVITATION',
      issue_id: null,
      issue: null,
      title: 'Project invitation',
      message: 'You were invited as QA.',
    }),
    USER_DEV,
    null,
  )
  assert.equal(invite.ctaPath, '/projects/join')
  assert.equal(invite.ctaLabel, 'Review invitation')
  assert.equal(invite.needsAction, true)

  const aiFinding = describeNotification(
    makeNotification({
      type: 'AI_FINDING_SUBMITTED',
      actor_id: null,
      actor: null,
      issue_id: null,
      issue: null,
      title: '[PAY] New critical-priority AI finding awaiting review',
      message: 'Null pointer in webhook parser (src/webhook.ts:42)',
    }),
    USER_QA,
    'OWNER',
  )
  assert.equal(aiFinding.actorName, 'AI Assistant')
  assert.equal(aiFinding.badgeLabel, 'AI Finding')
  assert.equal(aiFinding.ctaPath, '/ai-findings')
  assert.equal(aiFinding.ctaLabel, 'Review findings')
  assert.equal(aiFinding.needsAction, true)
  assert.equal(aiFinding.contextExcerpt, 'Null pointer in webhook parser (src/webhook.ts:42)')

  const roleChanged = describeNotification(
    makeNotification({
      type: 'ROLE_CHANGED',
      issue_id: null,
      issue: null,
      title: 'Your role in PulsePay Checkout changed to Qa',
      message: 'Updated from Developer to Qa in [PAY].',
    }),
    USER_DEV,
    'QA',
  )
  assert.equal(roleChanged.badgeLabel, 'Role Updated')
  assert.equal(roleChanged.ctaPath, '/members')
  assert.equal(roleChanged.ctaLabel, 'View members')
  assert.equal(roleChanged.contextExcerpt, 'Updated from Developer to Qa in [PAY].')
})

test('describeNotification fullContext mode preserves long multi-line details and secondary QA notes', () => {
  const longReason = `${'Step 1: Open checkout on Safari iOS.\nStep 2: Switch USD to PHP.\n'}${'Observed mismatch details. '.repeat(12)}END_MARKER`
  const notif = makeNotification({
    type: 'QA_FAILED',
    issue: {
      ...makeNotification().issue,
      status: 'FAILED',
    },
    latestQa: {
      result: 'FAILED',
      failure_reason: longReason,
      comment: 'Confirmed on iOS 18.2 staging build #412.',
      verified_at: '2026-12-18T03:29:00Z',
    },
  })

  const compact = describeNotification(notif, USER_DEV, 'DEVELOPER')
  assert.ok(compact.contextExcerpt && compact.contextExcerpt.length <= 220)
  assert.ok(!compact.contextExcerpt.includes('\n'))
  assert.equal(compact.secondaryNote, null)

  const expanded = describeNotification(notif, USER_DEV, 'DEVELOPER', { fullContext: true })
  assert.ok(expanded.contextExcerpt && expanded.contextExcerpt.includes('END_MARKER'))
  assert.ok(expanded.contextExcerpt.includes('\n'))
  assert.equal(expanded.secondaryNote, 'Confirmed on iOS 18.2 staging build #412.')
})

test('buildNotificationThreads groups issue events and filters cleanly by tab and project scope', () => {
  const n1 = makeNotification({
    id: 'n1',
    created_at: '2026-12-18T03:00:00Z',
    is_read: true,
    type: 'ISSUE_ASSIGNED',
  })
  const n2 = makeNotification({
    id: 'n2',
    created_at: '2026-12-18T03:45:00Z',
    is_read: false,
    type: 'COMMENT_ADDED',
    message: 'Added stack trace in attachments.',
  })
  const n3 = makeNotification({
    id: 'n3',
    project_id: PROJ_B,
    issue_id: ISSUE_2,
    project: { name: 'Atlas Admin', key: 'ATL' },
    issue: {
      id: ISSUE_2,
      issue_number: 4,
      title: 'Role filter resets pagination',
      status: 'DONE',
      priority: 'LOW',
      assignee_id: USER_DEV,
      reporter_id: USER_QA,
      resolve_by: null,
      deadline_mode: 'none',
    },
    type: 'ISSUE_DONE',
    is_read: true,
    created_at: '2026-12-18T02:00:00Z',
  })

  const threads = buildNotificationThreads([n1, n2, n3], USER_DEV, () => 'DEVELOPER')
  assert.equal(threads.length, 2)
  assert.equal(threads[0].issueCode, 'PAY-18')
  assert.equal(threads[0].notifications.length, 2)
  assert.equal(threads[0].unreadCount, 1)
  assert.equal(threads[0].latestNotification.id, 'n2')

  assert.equal(filterNotificationThreads(threads, 'all', null).length, 2)
  assert.equal(filterNotificationThreads(threads, 'unread', null).length, 1)
  assert.equal(filterNotificationThreads(threads, 'attention', null).length, 1)
  assert.equal(filterNotificationThreads(threads, 'all', PROJ_B).length, 1)
  assert.equal(filterNotificationThreads(threads, 'unread', PROJ_B).length, 0)
})

test('buildDeadlineAlerts ranks overdue before missed-stage and due-soon, skips DONE, and counts reminders accurately', () => {
  const now = new Date('2026-12-18T12:00:00Z')
  const baseRow = {
    project_id: PROJ_A,
    priority: 'HIGH',
    assignee_id: USER_DEV,
    reporter_id: USER_QA,
    deadline_timezone: 'UTC',
    start_timezone: 'UTC',
    ready_for_qa_timezone: 'UTC',
    qa_decision_timezone: 'UTC',
    resolve_timezone: 'UTC',
    start_time: null,
    ready_for_qa_time: null,
    qa_decision_time: null,
    resolve_time: null,
    start_cutoff_at: null,
    ready_for_qa_cutoff_at: null,
    qa_decision_cutoff_at: null,
    resolve_cutoff_at: null,
    work_cycle: 1,
    work_started_at: null,
    ready_for_qa_at: null,
    qa_decided_at: null,
    completed_at: null,
    project: { id: PROJ_A, key: 'PAY', name: 'PulsePay' },
  }

  const rows = [
    {
      ...baseRow,
      id: 'i-soon',
      issue_number: 21,
      title: 'Upcoming fix',
      status: 'OPEN',
      deadline_mode: 'single',
      start_by: null,
      ready_for_qa_by: null,
      qa_decision_by: null,
      resolve_by: '2026-12-21',
      is_overdue: false,
      has_missed_target: false,
      is_due_soon: true,
      next_deadline_at: '2026-12-21T23:59:59Z',
    },
    {
      ...baseRow,
      id: 'i-overdue',
      issue_number: 18,
      title: 'Overdue fix',
      status: 'FAILED',
      deadline_mode: 'single',
      start_by: null,
      ready_for_qa_by: null,
      qa_decision_by: null,
      resolve_by: '2026-12-16',
      is_overdue: true,
      has_missed_target: false,
      is_due_soon: false,
      next_deadline_at: '2026-12-16T23:59:59Z',
    },
    {
      ...baseRow,
      id: 'i-stage',
      issue_number: 19,
      title: 'Missed QA stage',
      status: 'IN_PROGRESS',
      deadline_mode: 'stages',
      start_by: '2026-12-15',
      ready_for_qa_by: '2026-12-17',
      qa_decision_by: '2026-12-22',
      resolve_by: '2026-12-25',
      work_started_at: '2026-12-15T10:00:00Z',
      is_overdue: false,
      has_missed_target: true,
      is_due_soon: false,
      next_deadline_at: '2026-12-17T23:59:59Z',
    },
    {
      ...baseRow,
      id: 'i-done',
      issue_number: 12,
      title: 'Already closed',
      status: 'DONE',
      deadline_mode: 'single',
      start_by: null,
      ready_for_qa_by: null,
      qa_decision_by: null,
      resolve_by: '2026-12-10',
      is_overdue: true,
      has_missed_target: false,
      is_due_soon: false,
      next_deadline_at: null,
    },
  ]

  const alerts = buildDeadlineAlerts(rows, USER_DEV, () => 'DEVELOPER', now, 'UTC')
  assert.deepEqual(
    alerts.map((a) => [a.issueId, a.severity]),
    [
      ['i-overdue', 'overdue'],
      ['i-stage', 'missed_stage'],
      ['i-soon', 'due_soon'],
    ],
  )
  assert.equal(alerts[0].actionHint.label, 'Fix QA failure')

  const bundle = {
    deadlineAlerts: alerts,
    pendingFindings: [
      { projectId: PROJ_A, projectKey: 'PAY', projectName: 'PulsePay', count: 2, latestTitle: 'Null header', latestCreatedAt: '2026-12-18T10:00:00Z' },
      { projectId: PROJ_B, projectKey: 'ATL', projectName: 'Atlas', count: 1, latestTitle: 'Auth bypass', latestCreatedAt: '2026-12-18T11:00:00Z' },
    ],
    pendingInvitesCount: 1,
  }
  assert.equal(countUrgentLiveReminders(bundle, null), 7)
  assert.equal(countUrgentLiveReminders(bundle, PROJ_A), 6)
  assert.equal(countUrgentLiveReminders(bundle, PROJ_B), 2)
})

test('formatRelativeTime formats recent durations and falls back to short dates after 7 days', () => {
  const now = Date.parse('2026-12-18T12:00:00Z')
  assert.equal(formatRelativeTime('2026-12-18T11:59:40Z', now), 'just now')
  assert.equal(formatRelativeTime('2026-12-18T11:45:00Z', now), '15m ago')
  assert.equal(formatRelativeTime('2026-12-18T09:00:00Z', now), '3h ago')
  assert.equal(formatRelativeTime('2026-12-15T12:00:00Z', now), '3d ago')
  assert.equal(formatRelativeTime('2026-12-01T12:00:00Z', now), 'Dec 1')
})
