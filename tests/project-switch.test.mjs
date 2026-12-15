import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveProjectSwitchDestination } from '../src/lib/projectSwitch.ts'
import { shouldSyncQueueUrl } from '../src/lib/issueQueue.ts'

test('switching projects always lands on /dashboard as a clean starting point', () => {
  for (const path of [
    '/dashboard',
    '/issues',
    '/issues/11111111-1111-4111-8111-111111111111',
    '/issues/new',
    '/my-tasks',
    '/members',
    '/project-settings',
    '/ai-findings',
    '/account-settings',
    '/notifications',
    '/projects/archived',
    '/support',
  ]) {
    const dest = resolveProjectSwitchDestination(path, 'Beta App', 'BETA')
    assert.equal(dest.targetPath, '/dashboard', `Expected /dashboard for ${path}`)
    assert.equal(dest.leavesCurrentView, path !== '/dashboard')
    assert.match(dest.transitionHint, /\[BETA\] Beta App/)
  }
})

test('switching from an open issue or new issue form provides specific transition hints', () => {
  const fromIssue = resolveProjectSwitchDestination(
    '/issues/11111111-1111-4111-8111-111111111111',
    'Beta App',
    'BETA',
  )
  assert.match(fromIssue.transitionHint, /leave this issue/i)

  const fromDraft = resolveProjectSwitchDestination('/issues/new', 'Beta App', 'BETA')
  assert.match(fromDraft.transitionHint, /draft stays saved/i)
})

test('queue URL canonicalization skips when navigation to /dashboard is already in flight', () => {
  assert.equal(shouldSyncQueueUrl('/issues', '/issues', '/issues'), true)
  assert.equal(shouldSyncQueueUrl('/my-tasks', '/my-tasks', '/my-tasks'), true)
  assert.equal(shouldSyncQueueUrl('/issues', '/issues', '/dashboard'), false)
  assert.equal(shouldSyncQueueUrl('/my-tasks', '/my-tasks', '/dashboard'), false)
  assert.equal(shouldSyncQueueUrl('/issues', '/dashboard', '/dashboard'), false)
})
