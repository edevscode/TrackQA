import { CheckCircle2, UserRoundX } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { IssueStatus, ProjectDashboardStats } from '../lib/database.types'
import { completionPercent, issueTotals } from '../lib/issueWork'

export default function IssueWorkOverview({
  stats,
  unassignedCount,
  owner,
}: {
  stats: ProjectDashboardStats | null
  unassignedCount: number
  owner: boolean
}) {
  const totals = issueTotals(stats)
  const percent = completionPercent(stats)
  const closedThisWeek = stats?.completed_this_week ?? 0

  const stages: {
    status: IssueStatus
    label: string
    count: number
    dot: string
    activeBox: string
    activeCount: string
  }[] = [
    {
      status: 'OPEN',
      label: 'Open',
      count: stats?.open_issues ?? 0,
      dot: 'bg-slate-400',
      activeBox: 'border-outline-variant bg-surface-container-low',
      activeCount: 'text-on-surface',
    },
    {
      status: 'IN_PROGRESS',
      label: 'In progress',
      count: stats?.in_progress_issues ?? 0,
      dot: 'bg-sky-500',
      activeBox: 'border-sky-600/30 bg-sky-500/8',
      activeCount: 'text-sky-900',
    },
    {
      status: 'FAILED',
      label: 'Needs rework',
      count: stats?.failed_issues ?? 0,
      dot: 'bg-rose-500',
      activeBox: 'border-rose-600/35 bg-rose-500/10',
      activeCount: 'text-rose-800',
    },
    {
      status: 'FOR_TESTING',
      label: 'Ready for QA',
      count: stats?.for_testing_issues ?? 0,
      dot: 'bg-indigo-500',
      activeBox: 'border-indigo-600/30 bg-indigo-500/8',
      activeCount: 'text-indigo-900',
    },
    {
      status: 'PASSED',
      label: 'Awaiting closure',
      count: stats?.passed_issues ?? 0,
      dot: 'bg-emerald-500',
      activeBox: 'border-emerald-600/30 bg-emerald-500/8',
      activeCount: 'text-emerald-900',
    },
  ]

  return (
    <section
      aria-label="Project workload"
      className="mb-md rounded-lg border border-outline-variant bg-surface-container-lowest p-md"
    >
      {/* Top Progress Header: Done vs Active at a glance */}
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <div>
          <div className="flex flex-wrap items-center gap-sm">
            <h2 className="text-headline-md font-semibold text-on-surface">Project progress</h2>
            {totals.all > 0 && (
              <span className="rounded-full bg-emerald-500/15 px-sm py-0.5 text-label-md font-semibold text-emerald-800">
                {percent}% complete
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-sm gap-y-0.5 text-body-md text-on-surface-variant">
            <Link to="/issues?view=active" className="font-medium text-on-surface hover:text-primary hover:underline">
              {totals.active} active
            </Link>
            <span>·</span>
            <Link
              to="/issues?view=completed"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
            >
              <CheckCircle2 size={15} />
              {totals.completed} completed
            </Link>
            {totals.all > 0 && (
              <>
                <span>·</span>
                <span className="text-body-md text-on-surface-variant">{totals.all} total</span>
              </>
            )}
          </div>
        </div>

        <Link
          to="/issues?view=completed"
          className={`rounded-md border px-sm py-xs text-right text-body-md font-medium transition-colors ${
            closedThisWeek > 0
              ? 'border-emerald-600/30 bg-emerald-500/10 text-emerald-900 hover:border-emerald-600/50'
              : 'border-outline-variant bg-surface-container-low text-on-surface-variant hover:border-outline'
          }`}
        >
          {closedThisWeek} closed this week
        </Link>
      </div>

      {/* Clear Done vs Not-Done Visual Progress Bar */}
      <div className="mt-sm mb-md">
        <div
          role="progressbar"
          aria-label="Project completion progress"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-2 w-full overflow-hidden rounded-full bg-surface-container"
        >
          <div
            className="h-full rounded-full bg-emerald-600 transition-all duration-300"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>

      {/* Active Stage Breakdown (quiet neutral when 0, semantic accent when > 0) */}
      <div className="grid grid-cols-2 gap-sm sm:grid-cols-3 xl:grid-cols-5">
        {stages.map((stage) => {
          const active = stage.count > 0
          return (
            <Link
              key={stage.status}
              to={`/issues?view=active&status=${stage.status}`}
              className={`rounded-md border px-sm py-sm transition-colors hover:border-primary/50 ${
                active
                  ? stage.activeBox
                  : 'border-outline-variant bg-surface-container-low hover:bg-surface-container-lowest'
              }`}
            >
              <span className="flex items-center gap-1.5 text-label-md font-semibold text-on-surface-variant">
                <span className={`h-2 w-2 shrink-0 rounded-full ${stage.dot}`} />
                <span className="truncate">{stage.label}</span>
              </span>
              <strong
                className={`mt-1 block font-mono text-headline-md font-bold ${
                  active ? stage.activeCount : 'text-on-surface-variant'
                }`}
              >
                {stage.count}
              </strong>
            </Link>
          )
        })}
      </div>

      {owner && unassignedCount > 0 && (
        <Link
          to="/issues?view=active&assignee=unassigned"
          className="mt-md flex items-center justify-between gap-sm rounded-md border border-amber-600/35 bg-amber-500/10 px-md py-xs text-body-md font-semibold text-amber-900 transition-colors hover:border-amber-600"
        >
          <span className="inline-flex items-center gap-xs">
            <UserRoundX size={16} className="shrink-0" />
            {unassignedCount} unassigned {unassignedCount === 1 ? 'issue needs' : 'issues need'} an owner
          </span>
          <span className="text-body-md">Assign →</span>
        </Link>
      )}
    </section>
  )
}
