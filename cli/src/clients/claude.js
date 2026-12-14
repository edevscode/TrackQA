import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { writeSecureFile, createBoundedBackup } from './fs-secure.js'
import { protectGitIgnore } from '../git-protect.js'

export const name = 'Claude Code'

export function isInstalled() {
  if (fs.existsSync(path.join(os.homedir(), '.claude.json'))) {
    return true
  }
  try {
    const checkBin = process.platform === 'win32' ? 'where' : 'which'
    execFileSync(checkBin, ['claude'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function getConfigPath() {
  return path.join(process.cwd(), '.mcp.json')
}

export async function configure({ endpoint, token, configPath }) {
  const configFile = configPath || getConfigPath()
  let config = {}

  if (fs.existsSync(configFile)) {
    try {
      const raw = fs.readFileSync(configFile, 'utf8').trim()
      if (raw) config = JSON.parse(raw)
    } catch {
      createBoundedBackup(configFile)
      config = {}
    }
  }

  config.mcpServers = config.mcpServers || {}
  config.mcpServers.trackqa = {
    type: 'http',
    url: endpoint,
    headers: {
      Authorization: `Bearer ${token}`,
    },
  }

  // Update .gitignore before writing workspace credentials so the file is never untracked
  protectGitIgnore(configFile)
  writeSecureFile(configFile, JSON.stringify(config, null, 2) + '\n')
  return { ok: true, targetPath: configFile }
}
