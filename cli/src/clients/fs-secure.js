import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

function assertNotSymlink(targetPath) {
  try {
    if (fs.lstatSync(targetPath).isSymbolicLink()) {
      throw new Error(`Refusing to write credentials through symbolic link: ${targetPath}`)
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') return
    throw err
  }
}

/**
 * Write configuration file containing credentials with restricted permissions (0o600).
 * - Refuses to follow symbolic links at the target path.
 * - Avoids rewriting if content is already identical (preserves mtime and file watchers).
 * - Writes atomically via a CSPRNG-named exclusive temporary file ('wx') to avoid
 *   corruption and symlink races.
 *
 * @param {string} filePath - Target file path
 * @param {string} data - File contents
 * @returns {boolean} - true if file was written/updated, false if unchanged
 */
export function writeSecureFile(filePath, data) {
  assertNotSymlink(filePath)

  if (fs.existsSync(filePath)) {
    try {
      const existing = fs.readFileSync(filePath, 'utf8')
      if (existing === data) {
        try { fs.chmodSync(filePath, 0o600) } catch {}
        return false
      }
    } catch {
      // If reading fails, proceed with write
    }
  }

  const dir = path.dirname(filePath)
  const suffix = crypto.randomBytes(8).toString('hex')
  const tempPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${suffix}`)

  try {
    fs.writeFileSync(tempPath, data, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    try {
      fs.chmodSync(tempPath, 0o600)
    } catch {
      // Non-fatal on platforms without POSIX mode support
    }
    assertNotSymlink(filePath)
    fs.renameSync(tempPath, filePath)
    return true
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath)
      }
    } catch {
      // Ignore cleanup error
    }
    if (err && /symbolic link/i.test(err.message)) {
      throw err
    }
    // Fallback: direct write only after re-verifying target is not a symlink
    assertNotSymlink(filePath)
    fs.writeFileSync(filePath, data, { encoding: 'utf8', mode: 0o600 })
    try { fs.chmodSync(filePath, 0o600) } catch {}
    return true
  }
}

/**
 * Creates a bounded backup of a corrupted configuration file.
 * Keeps at most 2 backup files (primary and .old), pruning older ones.
 * Never follows symbolic links at backup paths and creates backups with 0o600 mode.
 *
 * @param {string} filePath - Path to the corrupt configuration file
 */
export function createBoundedBackup(filePath) {
  if (!fs.existsSync(filePath)) return

  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  const primaryBackup = path.join(dir, `${base}.bak`)
  const secondaryBackup = path.join(dir, `${base}.bak.old`)

  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) return

    // Remove any pre-planted symlinks at backup paths before rotating
    for (const candidate of [primaryBackup, secondaryBackup]) {
      try {
        if (fs.lstatSync(candidate).isSymbolicLink()) {
          fs.unlinkSync(candidate)
        }
      } catch {}
    }

    if (fs.existsSync(primaryBackup)) {
      try {
        if (fs.existsSync(secondaryBackup)) {
          fs.unlinkSync(secondaryBackup)
        }
        fs.renameSync(primaryBackup, secondaryBackup)
      } catch {
        // Non-fatal rotation
      }
    }

    // Write backup via exclusive temp file + rename so it is never world-readable
    const content = fs.readFileSync(filePath)
    const suffix = crypto.randomBytes(8).toString('hex')
    const tmpBackup = path.join(dir, `.${base}.bak.tmp.${process.pid}.${suffix}`)
    try {
      fs.writeFileSync(tmpBackup, content, { mode: 0o600, flag: 'wx' })
      try { fs.chmodSync(tmpBackup, 0o600) } catch {}
      fs.renameSync(tmpBackup, primaryBackup)
    } catch {
      try { if (fs.existsSync(tmpBackup)) fs.unlinkSync(tmpBackup) } catch {}
      fs.writeFileSync(primaryBackup, content, { mode: 0o600 })
      try { fs.chmodSync(primaryBackup, 0o600) } catch {}
    }

    // Clean up any legacy unbounded .bak.<timestamp> files if present
    try {
      const files = fs.readdirSync(dir)
      const legacyPattern = new RegExp(`^${base.replace(/\./g, '\\.')}\\.bak\\.\\d+$`)
      for (const file of files) {
        if (legacyPattern.test(file)) {
          try { fs.unlinkSync(path.join(dir, file)) } catch {}
        }
      }
    } catch {}
  } catch {
    // Non-fatal backup failure
  }
}

/**
 * Create directory with restricted permissions (0o700) if it does not already exist.
 * Preserves existing directory permissions if it already exists.
 */
export function makeSecureDir(dirPath) {
  if (!dirPath || dirPath === '.' || dirPath === '/') return
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
    try {
      fs.chmodSync(dirPath, 0o700)
    } catch {
      // Non-fatal
    }
  }
}
