import fs from 'node:fs'
import path from 'node:path'

/**
 * Walks upward from startDir to locate the nearest Git repository root containing `.git`.
 *
 * @param {string} startDir
 * @returns {string | null}
 */
function findGitRoot(startDir) {
  let current = path.resolve(startDir)
  while (true) {
    if (fs.existsSync(path.join(current, '.git'))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

function isPatternCovered(lines, entry) {
  let covered = false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    if (line === `!${entry}` || line === `!/${entry}`) {
      covered = false
      continue
    }

    if (
      line === entry ||
      line === `/${entry}` ||
      (entry.startsWith('.vscode/') && (line === '.vscode' || line === '.vscode/' || line === '.vscode/*')) ||
      (entry === '.mcp.json' && line === '*.json')
    ) {
      covered = true
    }
  }
  return covered
}

/**
 * Ensures a relative file path (and its bounded backup files) containing sensitive
 * credentials is added to the Git repository root's .gitignore if not already ignored.
 *
 * @param {string} targetFilePath - Absolute or relative path to the configuration file
 * @param {string} [workspaceDir] - Starting directory to locate the Git repo (defaults to process.cwd())
 * @returns {boolean} - true if .gitignore was updated, false otherwise
 */
export function protectGitIgnore(targetFilePath, workspaceDir = process.cwd()) {
  try {
    const repoRoot = findGitRoot(workspaceDir)
    if (!repoRoot) return false

    const resolvedTarget = path.resolve(targetFilePath)
    const rel = path.relative(repoRoot, resolvedTarget).replace(/\\/g, '/')

    // Target must be inside the workspace repository
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false

    const gitignorePath = path.join(repoRoot, '.gitignore')
    let content = ''
    let lines = []
    if (fs.existsSync(gitignorePath)) {
      content = fs.readFileSync(gitignorePath, 'utf8')
      lines = content.split(/\r?\n/)
    }

    const candidates = [rel, `${rel}.bak`, `${rel}.bak.old`]
    const missing = candidates.filter(entry => !isPatternCovered(lines, entry))

    if (missing.length === 0) {
      return false
    }

    const prefix = content.length > 0 && !content.endsWith('\n') ? '\n' : ''
    const block = `${prefix}\n# TrackQA MCP client credentials\n${missing.join('\n')}\n`
    fs.appendFileSync(gitignorePath, block, 'utf8')
    return true
  } catch {
    return false
  }
}
