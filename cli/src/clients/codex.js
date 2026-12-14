import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { makeSecureDir, writeSecureFile } from './fs-secure.js'

export const name = 'Codex CLI'

export function isInstalled() {
  if (fs.existsSync(path.join(os.homedir(), '.codex'))) {
    return true
  }
  try {
    const checkBin = process.platform === 'win32' ? 'where' : 'which'
    execFileSync(checkBin, ['codex'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function getConfigPath() {
  return path.join(os.homedir(), '.codex', 'config.toml')
}

export function escapeTomlBasicString(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('Invalid control character in TOML configuration value')
  }
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function updateTomlSection(content, sectionHeader, newSection) {
  const escapedHeader = sectionHeader.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const headerRegex = new RegExp(`(?:^|\\r?\\n)(${escapedHeader})[ \\t]*(?:\\r?\\n|$)`)
  const match = headerRegex.exec(content)

  if (!match) {
    const trailing = content.endsWith('\n') || content === '' ? '' : '\n'
    return `${content}${trailing}\n${newSection.trim()}\n`
  }

  const headerStart = match.index + (match[0].startsWith('\n') ? 1 : match[0].startsWith('\r\n') ? 2 : 0)
  const afterHeaderStart = headerStart + sectionHeader.length
  const afterHeader = content.slice(afterHeaderStart)
  const nextSectionMatch = afterHeader.match(/\r?\n\[/)

  if (!nextSectionMatch) {
    const before = content.slice(0, headerStart).trimEnd()
    const prefix = before ? `${before}\n\n` : ''
    return `${prefix}${newSection.trim()}\n`
  }

  const nextHeaderIdx = afterHeaderStart + nextSectionMatch.index + (nextSectionMatch[0].startsWith('\r\n') ? 2 : 1)
  const before = content.slice(0, headerStart).trimEnd()
  const after = content.slice(nextHeaderIdx)
  const prefix = before ? `${before}\n\n` : ''
  return `${prefix}${newSection.trim()}\n\n${after}`
}

export async function configure({ endpoint, token, configPath }) {
  const configFile = configPath || getConfigPath()
  const configDir = path.dirname(configFile)

  makeSecureDir(configDir)

  const safeEndpoint = escapeTomlBasicString(endpoint)
  const safeToken = escapeTomlBasicString(token)

  let content = ''
  if (fs.existsSync(configFile)) {
    content = fs.readFileSync(configFile, 'utf8')
  }

  const sectionHeader = '[mcp_servers.trackqa]'
  const newSection = `[mcp_servers.trackqa]\nurl = "${safeEndpoint}"\nhttp_headers = { "Authorization" = "Bearer ${safeToken}" }`

  content = updateTomlSection(content, sectionHeader, newSection)
  writeSecureFile(configFile, content)
  return { ok: true, targetPath: configFile }
}
