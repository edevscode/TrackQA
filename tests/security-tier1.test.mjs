import test from 'node:test'
import assert from 'node:assert/strict'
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
