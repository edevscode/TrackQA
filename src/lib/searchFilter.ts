const PG_INT4_MAX = 2_147_483_647

/**
 * Parses a positive 32-bit issue number from a search string (e.g. "#42" or "QA-42"),
 * returning null when absent or outside PostgreSQL int4 range.
 */
export function parseSearchIssueNumber(rawQuery: string): number | null {
  const match = rawQuery.trim().match(/^[^\d]*(\d+)/)
  if (!match) return null
  const parsed = Number.parseInt(match[1], 10)
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > PG_INT4_MAX) {
    return null
  }
  return parsed
}

/**
 * Removes PostgREST `.or()` logic-tree / quoting metacharacters (`,`, `(`, `)`, `"`, `\`)
 * so user input cannot alter filter structure or trigger parser 400 errors.
 */
export function sanitizePostgrestOrValue(rawQuery: string): string {
  return rawQuery
    .trim()
    .replace(/[,()\\"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

/**
 * Builds a safe PostgREST `.or()` filter string matching issue title or issue number.
 */
export function buildIssueSearchOrFilter(rawQuery: string, issueNum: number): string {
  const safeTitle = sanitizePostgrestOrValue(rawQuery)
  const clauses: string[] = []
  if (safeTitle) {
    clauses.push(`title.ilike.%${safeTitle}%`)
  }
  if (Number.isSafeInteger(issueNum) && issueNum > 0 && issueNum <= PG_INT4_MAX) {
    clauses.push(`issue_number.eq.${issueNum}`)
  }
  return clauses.join(',')
}
