import * as z from 'zod'

// Character bounds complement the handler's total request-byte limit.
// Values are preserved exactly so retries compare the same payload in SQL.
const nonblank = (maximum: number) => z.string().min(1).max(maximum).refine((value) => value.trim().length > 0)

export const findingInput = z.object({
  project_id: z.uuid().describe('Authorized TrackQA project UUID returned by trackqa_list_projects.'),
  submission_id: nonblank(128).describe('Stable identifier for this finding, e.g. a UUID. Reuse with identical content when retrying; use a new identifier for a new finding.'),
  title: nonblank(240).describe('Concise, specific bug summary (e.g. "Login button ignores click on expired session").'),
  description: nonblank(8000).describe('Clear overview of the defect, context, and root cause. Keep reproduction steps, expected result, and actual result in their dedicated required fields rather than merging everything here.'),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).describe('Suggested priority based on user and system impact.'),
  steps_to_reproduce: nonblank(4000).describe('Required numbered step-by-step instructions to reproduce the defect reliably.'),
  expected_result: nonblank(2000).describe('Required description of the expected correct behavior.'),
  actual_result: nonblank(2000).describe('Required description of the actual observed failure or incorrect behavior.'),
  file_path: nonblank(1024).optional().describe('Relative path to the affected source file. Include whenever the defect is verified in source code; omit rather than guessing if not file-specific.'),
  line_start: z.number().int().min(1).max(2_147_483_647).optional().describe('Starting 1-based line number in file_path (requires file_path).'),
  line_end: z.number().int().min(1).max(2_147_483_647).optional().describe('Ending 1-based line number in file_path (requires line_start and must be >= line_start).'),
  evidence_excerpt: z.string().max(4000).optional().describe('Untrusted supporting code snippet, stack trace, or observed log output. Include when verified; exclude credentials, secrets, and personal data.'),
  environment_device: nonblank(200).optional().describe('Device or OS where observed (e.g. "Windows 11 Desktop", "macOS 15"). Include only when known.'),
  environment_browser: nonblank(200).optional().describe('Browser or runtime where observed (e.g. "Chrome 131", "Node.js 22"). Include only when known.'),
  environment_app_version: nonblank(200).optional().describe('App build, commit, or package version where observed (e.g. "v0.2.4"). Include only when known.'),
}).strict().superRefine((value, context) => {
  if (value.line_start !== undefined && value.file_path === undefined
    || value.line_end !== undefined && (value.line_start === undefined || value.line_end < value.line_start)) {
    context.addIssue({ code: 'custom', message: 'Lines require a file path and a valid start/end range.' })
  }
})

export type FindingInput = z.infer<typeof findingInput>
export const findingReceipt = z.object({
  id: z.uuid(), project_id: z.uuid(), status: z.enum(['PENDING', 'CONFIRMED', 'REJECTED']),
  issue_id: z.uuid().nullable(), created_at: z.iso.datetime({ offset: true }),
}).strict()
export type FindingReceipt = z.infer<typeof findingReceipt>
