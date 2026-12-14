import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { safeRedirect } from '../src/lib/safeRedirect.ts'
import { isAllowedLegacyCloudinaryUrl } from '../src/lib/attachmentUrl.ts'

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
