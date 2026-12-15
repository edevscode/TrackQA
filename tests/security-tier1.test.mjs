import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  clearPendingAuthRedirect,
  peekPendingAuthRedirect,
  safeRedirect,
  savePendingAuthRedirect,
} from '../src/lib/safeRedirect.ts'
import { isAllowedAvatarUrl, isAllowedLegacyCloudinaryUrl } from '../src/lib/attachmentUrl.ts'
import { isPasswordStrong, validatePasswordStrength } from '../src/lib/passwordPolicy.ts'
import {
  buildIssueSearchOrFilter,
  parseSearchIssueNumber,
  sanitizePostgrestOrValue,
} from '../src/lib/searchFilter.ts'

test('safeRedirect permits relative app paths and blocks external or malformed targets', () => {
  assert.equal(safeRedirect('/dashboard'), '/dashboard')
  assert.equal(safeRedirect('/issues/123?tab=comments#top'), '/issues/123?tab=comments#top')
  assert.equal(safeRedirect('/authorize-agent?port=51234&state=abcdef1234567890'), '/authorize-agent?port=51234&state=abcdef1234567890')

  assert.equal(safeRedirect(null), '/dashboard')
  assert.equal(safeRedirect(''), '/dashboard')
  assert.equal(safeRedirect('https://evil.example/phish'), '/dashboard')
  assert.equal(safeRedirect('http://evil.example'), '/dashboard')
  assert.equal(safeRedirect('//evil.example/path'), '/dashboard')
  assert.equal(safeRedirect('/\\evil.example/path'), '/dashboard')
  assert.equal(safeRedirect('javascript:alert(1)'), '/dashboard')
  assert.equal(safeRedirect('dashboard'), '/dashboard')
})

test('pending post-auth redirect preserves /authorize-agent across OAuth, expires cleanly, and rejects unsafe or default paths', () => {
  const store = new Map()
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)) },
    removeItem: (k) => { store.delete(k) },
  }
  const now = 1_700_000_000_000
  const authTarget = '/authorize-agent?port=51234&state=abcdef1234567890&mode=post&project=11111111-1111-4111-8111-111111111111'

  // Valid MCP authorize target persists and stays readable across StrictMode double-renders
  assert.equal(savePendingAuthRedirect(authTarget, storage, now), authTarget)
  assert.equal(peekPendingAuthRedirect(storage, now + 1000), authTarget)
  assert.equal(peekPendingAuthRedirect(storage, now + 2000), authTarget)

  // Expired redirect is cleared and ignored
  assert.equal(peekPendingAuthRedirect(storage, now + 6 * 60 * 1000), null)
  assert.equal(store.size, 0)

  // Clearing explicitly removes saved target
  savePendingAuthRedirect(authTarget, storage, now)
  clearPendingAuthRedirect(storage)
  assert.equal(peekPendingAuthRedirect(storage, now + 1000), null)

  // Default/auth routes and external URLs are never persisted and clear any previous pending target
  for (const rejected of [null, '', '/dashboard', '/login', '/signup', 'https://evil.example/phish', '//evil.example']) {
    savePendingAuthRedirect(authTarget, storage, now)
    assert.equal(savePendingAuthRedirect(rejected, storage, now), null)
    assert.equal(peekPendingAuthRedirect(storage, now + 1000), null)
  }

  // Tampered storage payload is rejected and cleaned up
  storage.setItem('trackqa:postAuthRedirect', JSON.stringify({ target: 'https://evil.example', expiresAt: now + 60_000 }))
  assert.equal(peekPendingAuthRedirect(storage, now), null)
  assert.equal(store.size, 0)
})

test('isAllowedLegacyCloudinaryUrl pins legacy Cloudinary assets to the configured cloud name', () => {
  assert.equal(
    isAllowedLegacyCloudinaryUrl('https://res.cloudinary.com/my-cloud/image/upload/v1/evidence.png', 'my-cloud'),
    true,
  )
  assert.equal(
    isAllowedLegacyCloudinaryUrl('https://res.cloudinary.com/attacker-cloud/image/upload/v1/phish.png', 'my-cloud'),
    false,
  )
  assert.equal(
    isAllowedLegacyCloudinaryUrl('http://res.cloudinary.com/my-cloud/image/upload/v1/evidence.png', 'my-cloud'),
    false,
  )
  assert.equal(
    isAllowedLegacyCloudinaryUrl('https://user@res.cloudinary.com/my-cloud/image/upload/v1/evidence.png', 'my-cloud'),
    false,
  )
  assert.equal(
    isAllowedLegacyCloudinaryUrl('javascript:alert(1)', 'my-cloud'),
    false,
  )
})

test('vercel.json configures strict security headers and CSP supporting Supabase, Cloudinary, and localhost POST callback', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  const rule = config.headers?.find((entry) => entry.source === '/(.*)')
  assert.ok(rule, 'Expected catch-all headers rule in vercel.json')

  const headers = Object.fromEntries(rule.headers.map((h) => [h.key.toLowerCase(), h.value]))
  assert.equal(headers['x-frame-options'], 'DENY')
  assert.equal(headers['x-content-type-options'], 'nosniff')
  assert.equal(headers['referrer-policy'], 'strict-origin-when-cross-origin')
  assert.match(headers['strict-transport-security'], /max-age=\d+/)

  const csp = headers['content-security-policy']
  assert.match(csp, /frame-ancestors 'none'/)
  assert.match(csp, /script-src 'self'/)
  assert.match(csp, /object-src 'none'/)
  assert.match(csp, /https:\/\/\*\.supabase\.co/)
  assert.match(csp, /wss:\/\/\*\.supabase\.co/)
  assert.match(csp, /https:\/\/api\.cloudinary\.com/)
  assert.match(csp, /http:\/\/127\.0\.0\.1:\*/)
})

test('frontend project queries explicitly exclude access_code from shared project fetches', () => {
  const source = readFileSync(new URL('../src/lib/projectColumns.ts', import.meta.url), 'utf8')
  const match = source.match(/PROJECT_PUBLIC_COLUMNS\s*=\s*'([^']+)'/)
  assert.ok(match, 'Expected PROJECT_PUBLIC_COLUMNS constant')
  assert.doesNotMatch(match[1], /\baccess_code\b/)
  for (const file of ['../src/contexts/ProjectContext.tsx', '../src/pages/ArchivedProjects.tsx', '../src/pages/IssueDetail.tsx']) {
    const content = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(content, /projects\(\*\)/, `${file} must not select projects(*)`)
  }
})

test('passwordPolicy enforces consistent strength rules across SignUp, ResetPassword, and AccountSettings', () => {
  assert.equal(isPasswordStrong('TrackQA!2026'), true)
  assert.equal(validatePasswordStrength('TrackQA!2026'), null)

  for (const weak of ['short1!', 'alllower1!', 'NoDigits!!', 'NoSpecial1', '']) {
    assert.equal(isPasswordStrong(weak), false, `Expected "${weak}" to be rejected`)
    assert.ok(validatePasswordStrength(weak), `Expected error message for "${weak}"`)
  }
})

test('isAllowedAvatarUrl permits trusted avatar hosts and blocks arbitrary or unsafe URLs', () => {
  assert.equal(
    isAllowedAvatarUrl('https://res.cloudinary.com/my-cloud/image/upload/v1/avatar.webp', 'my-cloud'),
    true,
  )
  assert.equal(
    isAllowedAvatarUrl('https://lh3.googleusercontent.com/a/ACg8ocK_example=s96-c', 'my-cloud'),
    true,
  )
  assert.equal(
    isAllowedAvatarUrl('https://mzeuimqfrswrwoaqjdmp.supabase.co/storage/v1/object/public/avatars/u1.png', 'my-cloud'),
    true,
  )

  for (const bad of [
    null,
    undefined,
    '',
    'http://res.cloudinary.com/my-cloud/image/upload/v1/avatar.png',
    'https://res.cloudinary.com/other-cloud/image/upload/v1/avatar.png',
    'https://evil.example/tracker.png',
    'https://mzeuimqfrswrwoaqjdmp.supabase.co/storage/v1/object/public/issue-attachments/secret.png',
    'https://mzeuimqfrswrwoaqjdmp.supabase.co/storage/v1/object/public/avatars/',
    'https://user@lh3.googleusercontent.com/a/example',
    'https://lh3.googleusercontent.com:8443/a/example',
    'javascript:alert(1)',
    'data:image/svg+xml,<svg/>',
  ]) {
    assert.equal(isAllowedAvatarUrl(bad, 'my-cloud'), false, `Expected "${bad}" to be rejected`)
  }
})

test('searchFilter strips PostgREST .or() metacharacters and bounds issue number parsing', () => {
  assert.equal(parseSearchIssueNumber('#42'), 42)
  assert.equal(parseSearchIssueNumber('QA-108'), 108)
  assert.equal(parseSearchIssueNumber('login bug'), null)
  assert.equal(parseSearchIssueNumber('0'), null)
  assert.equal(parseSearchIssueNumber('999999999999'), null)

  assert.equal(
    sanitizePostgrestOrValue('12,status.eq.DONE'),
    '12 status.eq.DONE',
  )
  assert.equal(
    buildIssueSearchOrFilter('QA-42', 42),
    'title.ilike.%QA-42%,issue_number.eq.42',
  )

  const injected = buildIssueSearchOrFilter('12),or(priority.eq.URGENT,"x\\y")', 12)
  assert.equal(injected, 'title.ilike.%12 or priority.eq.URGENT x y%,issue_number.eq.12')
  // Only the single comma separating our two intended clauses is allowed.
  assert.equal(injected.split(',').length, 2)
  assert.doesNotMatch(injected, /[()"\\]/)
})
