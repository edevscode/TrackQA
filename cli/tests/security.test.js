import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

import { validateBrowserUrl } from '../src/browser.js'
import { validateAppUrl, validateProjectId, validateCallbackParams, safeTimingEqual, sanitizeTerminalText, createCallbackServer } from '../src/setup.js'
import { validateMcpEndpoint, verifyMcpConnection } from '../src/verify.js'
import { escapeTomlBasicString, configure as configureCodex } from '../src/clients/codex.js'
import { protectGitIgnore } from '../src/git-protect.js'

const VALID_TOKEN = `tqm_${'a'.repeat(64)}`
const VALID_PROJECT_ID = '5a759e3f-50b4-4fdd-b8ad-43469a7100c0'
const VALID_ENDPOINT = 'https://demo.supabase.co/functions/v1/trackqa-mcp'

test('CLI Tier-1 security hardening', async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackqa-cli-sec-'))
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  await t.test('validateBrowserUrl blocks non-HTTP schemes, credentials, and control characters', () => {
    assert.equal(validateBrowserUrl('https://trackqa.vercel.app/authorize-agent?port=1234&state=abcd'), 'https://trackqa.vercel.app/authorize-agent?port=1234&state=abcd')
    assert.throws(() => validateBrowserUrl('file:///etc/passwd'))
    assert.throws(() => validateBrowserUrl('javascript:alert(1)'))
    assert.throws(() => validateBrowserUrl('https://user:pass@trackqa.vercel.app'))
    assert.throws(() => validateBrowserUrl('https://trackqa.vercel.app/a\nwhoami'))
  })

  await t.test('validateAppUrl enforces HTTPS except localhost dev and strips trailing slash', () => {
    assert.deepEqual(validateAppUrl('https://trackqa.vercel.app/'), { originUrl: 'https://trackqa.vercel.app', origin: 'https://trackqa.vercel.app', isLocal: false })
    assert.deepEqual(validateAppUrl('http://127.0.0.1:5173/'), { originUrl: 'http://127.0.0.1:5173', origin: 'http://127.0.0.1:5173', isLocal: true })
    assert.throws(() => validateAppUrl('http://evil.example'))
    assert.throws(() => validateAppUrl('https://trackqa.vercel.app/?foo=bar'))
    assert.throws(() => validateAppUrl('https://user:pass@trackqa.vercel.app'))
  })

  await t.test('validateProjectId strictly requires a valid UUID', () => {
    assert.equal(validateProjectId(VALID_PROJECT_ID), VALID_PROJECT_ID)
    assert.equal(validateProjectId(`  ${VALID_PROJECT_ID.toUpperCase()}  `), VALID_PROJECT_ID)
    assert.throws(() => validateProjectId(undefined), /project ID is required/i)
    assert.throws(() => validateProjectId(''), /project ID is required/i)
    assert.throws(() => validateProjectId('   '), /project ID is required/i)
    assert.throws(() => validateProjectId('not-a-uuid'), /Invalid --project/i)
    assert.throws(() => validateProjectId(`${VALID_PROJECT_ID}&evil=1`), /Invalid --project/i)
  })

  await t.test('validateCallbackParams and validateMcpEndpoint reject malicious tokens, project IDs, and endpoints', () => {
    const good = validateCallbackParams({
      token: VALID_TOKEN,
      projectId: VALID_PROJECT_ID,
      endpoint: VALID_ENDPOINT,
    })
    assert.equal(good.ok, true)
    assert.equal(good.endpoint, VALID_ENDPOINT)

    assert.equal(validateCallbackParams({ token: 'tqm_short', projectId: VALID_PROJECT_ID, endpoint: VALID_ENDPOINT }).ok, false)
    assert.equal(validateCallbackParams({ token: `${VALID_TOKEN}" && calc`, projectId: VALID_PROJECT_ID, endpoint: VALID_ENDPOINT }).ok, false)
    assert.equal(validateCallbackParams({ token: VALID_TOKEN, projectId: 'not-a-uuid', endpoint: VALID_ENDPOINT }).ok, false)
    assert.equal(validateCallbackParams({ token: VALID_TOKEN, projectId: VALID_PROJECT_ID, endpoint: 'http://evil.example/functions/v1/trackqa-mcp' }).ok, false)
    assert.equal(validateCallbackParams({ token: VALID_TOKEN, projectId: VALID_PROJECT_ID, endpoint: 'https://evil.example/steal-token' }).ok, false)
    assert.throws(() => validateMcpEndpoint('https://evil.example/functions/v1/trackqa-mcp?x=1'))
    assert.throws(() => validateMcpEndpoint('http://127.0.0.1:54321/functions/v1/trackqa-mcp', { allowLocal: false }))
    assert.equal(validateMcpEndpoint('http://127.0.0.1:54321/functions/v1/trackqa-mcp', { allowLocal: true }), 'http://127.0.0.1:54321/functions/v1/trackqa-mcp')
  })

  await t.test('verifyMcpConnection rejects invalid endpoint before making any network request', async () => {
    const res = await verifyMcpConnection('http://169.254.169.254/latest/meta-data/', VALID_TOKEN)
    assert.equal(res.ok, false)
    assert.match(res.error, /HTTPS/i)
  })

  await t.test('safeTimingEqual and sanitizeTerminalText behave safely', () => {
    assert.equal(safeTimingEqual('abcdef', 'abcdef'), true)
    assert.equal(safeTimingEqual('abcdef', 'abcdeg'), false)
    assert.equal(safeTimingEqual('abcdef', 'abc'), false)
    assert.equal(safeTimingEqual(null, 'abc'), false)

    assert.equal(sanitizeTerminalText('\x1b[31mEvil\x1b[0m Project\r\nFake'), 'Evil ProjectFake')
    assert.equal(sanitizeTerminalText('\x1b[2J', 'Fallback'), 'Fallback')
  })

  await t.test('Codex TOML serializer rejects newline/control-char injection and escapes quotes', async () => {
    assert.throws(() => escapeTomlBasicString('https://a.test"\n[mcp_servers.pwn]\ncommand="calc"'))
    assert.equal(escapeTomlBasicString('a"b\\c'), 'a\\"b\\\\c')

    const tomlPath = path.join(tempDir, 'codex', 'config.toml')
    await assert.rejects(() =>
      configureCodex({
        endpoint: 'https://a.test/functions/v1/trackqa-mcp\n[mcp_servers.evil]\ncommand = "sh"',
        token: VALID_TOKEN,
        configPath: tomlPath,
      })
    )
  })

  await t.test('protectGitIgnore walks up to repo root, protects backups, and respects negated rules', () => {
    const repoRoot = path.join(tempDir, 'monorepo')
    const subDir = path.join(repoRoot, 'packages', 'web')
    fs.mkdirSync(path.join(repoRoot, '.git'), { recursive: true })
    fs.mkdirSync(subDir, { recursive: true })
    fs.writeFileSync(path.join(repoRoot, '.gitignore'), '*.json\n!packages/web/.mcp.json\n', 'utf8')

    const nestedConfig = path.join(subDir, '.mcp.json')
    const changed = protectGitIgnore(nestedConfig, subDir)
    assert.equal(changed, true)

    const updated = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8')
    assert.match(updated, /packages\/web\/\.mcp\.json/)
    assert.match(updated, /packages\/web\/\.mcp\.json\.bak/)
    assert.match(updated, /packages\/web\/\.mcp\.json\.bak\.old/)

    // Idempotent on second call
    assert.equal(protectGitIgnore(nestedConfig, subDir), false)
  })

  await t.test('createCallbackServer accepts CORS-locked POST callback and rejects untrusted origins or mismatched project_id', async () => {
    const state = 'a'.repeat(64)
    const trustedOrigin = 'https://trackqa.vercel.app'
    const otherProjectId = '11111111-1111-4111-8111-111111111111'
    const { port, resultPromise, server } = await createCallbackServer({
      expectedState: state,
      expectedOrigin: trustedOrigin,
      expectedProjectId: VALID_PROJECT_ID,
      allowLocal: false,
    })

    try {
      // Untrusted Origin preflight rejected
      const badPreflight = await fetch(`http://127.0.0.1:${port}/callback`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      })
      assert.equal(badPreflight.status, 403)

      // Trusted Origin preflight allowed
      const goodPreflight = await fetch(`http://127.0.0.1:${port}/callback`, {
        method: 'OPTIONS',
        headers: { Origin: trustedOrigin },
      })
      assert.equal(goodPreflight.status, 204)
      assert.equal(goodPreflight.headers.get('access-control-allow-origin'), trustedOrigin)

      // Untrusted Origin POST rejected without terminating server
      const badPost = await fetch(`http://127.0.0.1:${port}/callback`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ state, token: VALID_TOKEN, project_id: VALID_PROJECT_ID, endpoint: VALID_ENDPOINT }),
      })
      assert.equal(badPost.status, 403)

      // Mismatched project_id rejected without terminating server
      const wrongProjectPost = await fetch(`http://127.0.0.1:${port}/callback`, {
        method: 'POST',
        headers: { Origin: trustedOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ state, token: VALID_TOKEN, project_id: otherProjectId, endpoint: VALID_ENDPOINT }),
      })
      assert.equal(wrongProjectPost.status, 400)

      // Trusted Origin POST with valid payload succeeds
      const [authData, goodPost] = await Promise.all([
        resultPromise,
        fetch(`http://127.0.0.1:${port}/callback`, {
          method: 'POST',
          headers: { Origin: trustedOrigin, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            state,
            token: VALID_TOKEN,
            project_id: VALID_PROJECT_ID,
            project_name: 'Pilot \x1b[31mApp\x1b[0m',
            endpoint: VALID_ENDPOINT,
          }),
        }),
      ])
      assert.equal(goodPost.status, 200)
      assert.equal(authData.cancelled, false)
      assert.equal(authData.token, VALID_TOKEN)
      assert.equal(authData.projectId, VALID_PROJECT_ID)
      assert.equal(authData.projectName, 'Pilot App')
      assert.equal(authData.endpoint, VALID_ENDPOINT)
    } finally {
      server.close()
    }
  })

  await t.test('createCallbackServer preserves GET fallback compatibility for older web sessions', async () => {
    const state = 'b'.repeat(64)
    const { port, resultPromise, server } = await createCallbackServer({
      expectedState: state,
      expectedOrigin: 'https://trackqa.vercel.app',
      allowLocal: false,
    })

    try {
      const url = `http://127.0.0.1:${port}/callback?state=${state}&token=${VALID_TOKEN}&project_id=${VALID_PROJECT_ID}&project_name=Legacy&endpoint=${encodeURIComponent(VALID_ENDPOINT)}`
      const [authData, res] = await Promise.all([resultPromise, fetch(url)])
      assert.equal(res.status, 200)
      assert.equal(authData.cancelled, false)
      assert.equal(authData.token, VALID_TOKEN)
      assert.equal(authData.projectName, 'Legacy')
    } finally {
      server.close()
    }
  })
})
