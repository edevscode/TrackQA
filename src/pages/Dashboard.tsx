import DeadlineOverview from '../components/DeadlineOverview'
import IssueWorkOverview from '../components/IssueWorkOverview'
import {
  issueStatusLabels,
  nextActionHint,
  workGroup,
  workGroupOrder,
  type ActionHintTone,
} from '../lib/issueWork'
import { useDeadlineClock } from '../hooks/useDeadlineClock'
import LoadError from '../components/LoadError'
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUp,
  ChevronUp,
  Clock,
  Equal,
  Plus,
  RefreshCw,
  Zap,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Avatar from '../components/Avatar'
import Sidebar from '../components/Sidebar'
import TopBar from '../components/TopBar'
import { useAuth } from '../contexts/AuthContext'
import { useProject } from '../contexts/ProjectContext'
import { useRealtimeSync } from '../hooks/useRealtimeSync'
import {
  fetchDashboardData,
  prefetchIssuesData,
  queryCache,
  type DashboardRecentIssue,
  type DashboardTask,
} from '../lib/cache'
import type {
  IssuePriority,
  IssueStatus,
  ProjectDashboardStats,
} from '../lib/database.types'

const statusTone: Record<
  IssueStatus,
  { label: string; badge: string; dot: string }
> = {
  OPEN: {
    label: issueStatusLabels.OPEN,
    badge: 'bg-surface-container-low border border-outline-variant text-on-surface-variant',
    dot: 'bg-slate-400',
  },
  IN_PROGRESS: {
    label: issueStatusLabels.IN_PROGRESS,
    badge: 'bg-sky-500/10 border border-sky-600/30 text-sky-900',
    dot: 'bg-sky-500',
  },
  FOR_TESTING: {
    label: issueStatusLabels.FOR_TESTING,
    badge: 'bg-indigo-500/10 border border-indigo-600/30 text-indigo-900 font-semibold',
    dot: 'bg-indigo-500',
  },
  PASSED: {
    label: issueStatusLabels.PASSED,
    badge: 'bg-emerald-500/10 border border-emerald-600/30 text-emerald-900',
    dot: 'bg-emerald-500',
  },
  FAILED: {
    label: issueStatusLabels.FAILED,
    badge: 'bg-rose-500/10 border border-rose-600/30 text-rose-900 font-semibold',
    dot: 'bg-rose-500',
  },
  DONE: {
    label: issueStatusLabels.DONE,
    badge: 'bg-emerald-500/10 border border-emerald-600/25 text-emerald-900',
    dot: 'bg-emerald-600',
  },
}

const actionToneClass: Record<ActionHintTone, string> = {
  urgent: 'border-rose-600/35 bg-rose-500/12 text-rose-900 font-semibold',
  action: 'border-primary/25 bg-primary-fixed text-on-primary-fixed font-semibold',
  progress: 'border-sky-600/30 bg-sky-500/10 text-sky-900 font-medium',
  waiting: 'border-outline-variant bg-surface-container text-on-surface-variant font-medium',
  done: 'border-emerald-600/25 bg-emerald-500/10 text-emerald-900 font-medium',
}

const priorityConfig: Record<
  IssuePriority,
  { label: string; icon: typeof ChevronsUp; className: string }
> = {
  CRITICAL: { label: 'Critical', icon: ChevronsUp, className: 'text-rose-600' },
  HIGH: { label: 'High', icon: ChevronUp, className: 'text-amber-600' },
  MEDIUM: { label: 'Medium', icon: Equal, className: 'text-slate-500' },
  LOW: { label: 'Low', icon: ChevronDown, className: 'text-slate-400' },
}

type RecentIssue = DashboardRecentIssue
type MyTask = DashboardTask

function timeAgo(iso: string) {
  const diffMs = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

function Dashboard() {
  const [loadError, setLoadError] = useState<string | null>(null)
  const { profile, user } = useAuth()
  const { currentProject, currentRole, canReportIssues } = useProject()
  const [unassignedCount, setUnassignedCount] = useState(0)
  const requestVersion = useRef(0)
  const minute = useDeadlineClock()
  const previousMinute = useRef(minute)

  const [stats, setStats] = useState<ProjectDashboardStats | null>(null)
  const [recentIssues, setRecentIssues] = useState<RecentIssue[]>([])
  const [myTasks, setMyTasks] = useState<MyTask[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const loadData = useCallback(
    async (forceRefresh = false) => {
      if (!currentProject || !user) return

      const userId = user.id
      const cacheKey = `dashboard:${currentProject.id}:${userId}:active`
      const hasCached = !forceRefresh && queryCache.get(cacheKey)

      if (forceRefresh) {
        setRefreshing(true)
      } else if (!hasCached) {
        setLoading(true)
      }

      setLoadError(null)
      const version = ++requestVersion.current
      try {
        const [data] = await Promise.all([
          fetchDashboardData(currentProject.id, userId, { forceRefresh }),
          forceRefresh ? new Promise((r) => setTimeout(r, 500)) : Promise.resolve(),
        ])
        if (version !== requestVersion.current) return
        setStats(data.stats)
        setRecentIssues(data.recentIssues)
        setMyTasks(data.myTasks)
        setUnassignedCount(data.unassignedCount)
      } catch {
        if (version === requestVersion.current) setLoadError('Unable to load data. Check your connection and retry.')
      } finally {
        if (version === requestVersion.current) { setLoading(false); setRefreshing(false) }
      }

      prefetchIssuesData(currentProject.id)
    },
    [currentProject, user],
  )

  useEffect(() => {
    const clockChanged = previousMinute.current !== minute
    previousMinute.current = minute
    void loadData(clockChanged)
  }, [loadData, minute])

  useRealtimeSync({
    projectId: currentProject?.id,
    userId: profile?.id,
    onRefresh: () => loadData(true),
  })

  const today = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date())

  const personalTasks = [...myTasks].sort((a, b) => workGroupOrder(a, user?.id ?? '', currentRole) - workGroupOrder(b, user?.id ?? '', currentRole))
  const actionRequiredCount = personalTasks.filter(
    (task) => workGroup(task, user?.id ?? '', currentRole) === 'action',
  ).length

  return (
    <div className="flex min-h-screen bg-surface">
      <Sidebar />

      <div className="flex flex-1 flex-col min-w-0">
        <TopBar />

        <main className="flex-1 px-md py-md lg:px-lg lg:py-lg">
          <LoadError message={loadError} onRetry={() => void loadData(true)} />
          {/* Workbench Header Strip */}
          <div className="mb-lg flex flex-col gap-sm border-b border-outline-variant pb-md lg:flex-row lg:items-start lg:justify-between lg:gap-md">
            <div className="min-w-0 flex-1">
              <div className="flex items-start gap-sm min-w-0">
                <span className="mt-1 shrink-0 rounded bg-primary-fixed px-xs py-0.5 font-mono text-code-xs font-semibold text-on-primary-fixed">
                  {currentProject?.key ?? 'QA'}
                </span>
                <h1
                  title={currentProject?.name ?? 'Quality Assurance Workbench'}
                  className="min-w-0 flex-1 line-clamp-2 text-headline-lg font-bold tracking-tight text-on-surface xl:text-headline-xl"
                >
                  {currentProject?.name ?? 'Quality Assurance Workbench'}
                </h1>
              </div>
              <p className="mt-xs text-body-md text-on-surface-variant">
                Track bug fixes, test results, and overall project progress.
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-xs sm:gap-sm">
              <div className="hidden h-9 items-center gap-xs whitespace-nowrap rounded-md border border-outline-variant bg-surface-container-low px-sm text-body-md text-on-surface-variant xl:flex">
                <Calendar size={15} className="shrink-0 text-on-surface-variant" />
                <span>{today}</span>
              </div>
              <button
                type="button"
                onClick={() => loadData(true)}
                disabled={refreshing}
                title="Refresh sync data"
                aria-label="Refresh dashboard data"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-outline-variant bg-surface-container-lowest text-on-surface-variant transition-colors hover:border-outline hover:bg-surface-container hover:text-primary active:scale-95 disabled:opacity-50"
              >
                <RefreshCw
                  size={16}
                  className={refreshing ? 'animate-spin text-primary' : ''}
                />
              </button>
              {canReportIssues && (
                <Link
                  to="/issues/new"
                  className="inline-flex h-9 shrink-0 items-center gap-xs whitespace-nowrap rounded-md bg-primary px-md text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors lg:hidden"
                >
                  <Plus size={16} className="shrink-0" />
                  <span>New Issue</span>
                </Link>
              )}
            </div>
          </div>

          {loading ? (
            <div className="py-xl text-center">
              <p className="text-body-lg text-on-surface-variant">Loading workbench status…</p>
            </div>
          ) : (
            <>
              <IssueWorkOverview stats={stats} unassignedCount={unassignedCount} owner={currentRole === 'OWNER'} />
              <DeadlineOverview stats={stats} />

              {/* Two-Column Workbench Canvas */}
              <div className="grid grid-cols-1 gap-lg lg:grid-cols-12">
                {/* Left Column: Verification Backlog & Active Issues */}
                <div className="flex flex-col lg:col-span-8 min-w-0">
                  <div className="rounded-lg border border-outline-variant bg-surface-container-lowest">
                    <div className="flex flex-wrap items-center justify-between gap-sm border-b border-outline-variant px-lg py-md">
                      <div className="flex flex-wrap items-center gap-sm">
                        <h3 className="text-headline-md font-semibold text-on-surface">
                          Active Issues
                        </h3>
                      </div>
                      <Link
                        to="/issues?view=active"
                        className="inline-flex items-center gap-xs text-body-md font-semibold text-primary hover:underline"
                      >
                        <span>View Full Backlog</span>
                        <ArrowRight size={14} />
                      </Link>
                    </div>

                    {recentIssues.length === 0 ? (
                      <div className="px-lg py-xl text-center">
                        <p className="text-body-lg text-on-surface-variant">
                          No active issues. Completed history is available from the workload summary.
                        </p>

                      </div>
                    ) : (
                      <>
                        {/* Mobile List */}
                        <div className="divide-y divide-outline-variant md:hidden">
                          {recentIssues.map((issue) => {
                            const status = statusTone[issue.status]
                            const priority = priorityConfig[issue.priority]
                            const PriorityIcon = priority.icon

                            return (
                              <Link
                                key={issue.id}
                                to={`/issues/${issue.id}`}
                                className="flex items-start gap-sm p-md transition-colors hover:bg-surface-container-low"
                              >
                                <Avatar
                                  name={issue.assignee?.full_name}
                                  avatarUrl={issue.assignee?.avatar_url}
                                  size={32}
                                  className="shrink-0 border border-outline-variant"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-xs">
                                    <span className="font-mono text-code-sm font-semibold text-primary">
                                      {currentProject?.key}-{issue.issue_number}
                                    </span>
                                    <PriorityIcon size={14} className={priority.className} />
                                  </div>
                                  <p className="mt-xs truncate text-body-md font-medium text-on-surface">
                                    {issue.title}
                                  </p>
                                </div>
                                <span
                                  className={`shrink-0 rounded-full px-sm py-[2px] text-label-md ${status.badge}`}
                                >
                                  {status.label}
                                </span>
                              </Link>
                            )
                          })}
                        </div>

                        {/* Desktop Dense Table */}
                        <div className="hidden overflow-x-auto md:block">
                          <table className="w-full border-collapse text-left">
                            <thead>
                              <tr className="border-b border-outline-variant bg-surface-container-low text-label-md font-semibold uppercase tracking-wider text-on-surface-variant">
                                <th className="px-lg py-sm">ID</th>
                                <th className="px-lg py-sm">Summary</th>
                                <th className="px-lg py-sm">Status</th>
                                <th className="px-lg py-sm">Priority</th>
                                <th className="px-lg py-sm">Assignee</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-outline-variant">
                              {recentIssues.map((issue) => {
                                const status = statusTone[issue.status]
                                const priority = priorityConfig[issue.priority]
                                const PriorityIcon = priority.icon

                                return (
                                  <tr
                                    key={issue.id}
                                    className={`group transition-colors hover:bg-surface-container-low ${
                                      issue.status === 'FAILED' ? 'bg-rose-500/5' : ''
                                    }`}
                                  >
                                    <td className="whitespace-nowrap px-lg py-md">
                                      <Link
                                        to={`/issues/${issue.id}`}
                                        className="font-mono text-code-sm font-semibold text-primary hover:underline"
                                      >
                                        {currentProject?.key}-{issue.issue_number}
                                      </Link>
                                    </td>
                                    <td className="max-w-[320px] px-lg py-md">
                                      <Link
                                        to={`/issues/${issue.id}`}
                                        className="block truncate text-body-md font-medium text-on-surface transition-colors group-hover:text-primary"
                                      >
                                        {issue.title}
                                      </Link>
                                    </td>
                                    <td className="whitespace-nowrap px-lg py-md">
                                      <span
                                        className={`inline-flex items-center gap-xs rounded-full px-sm py-[2px] text-label-md ${status.badge}`}
                                      >
                                        <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
                                        {status.label}
                                      </span>
                                    </td>
                                    <td className="whitespace-nowrap px-lg py-md">
                                      <span
                                        className={`inline-flex items-center gap-xs text-body-md font-medium ${priority.className}`}
                                      >
                                        <PriorityIcon size={16} />
                                        {priority.label}
                                      </span>
                                    </td>
                                    <td className="whitespace-nowrap px-lg py-md">
                                      <div className="flex items-center gap-xs">
                                        <Avatar
                                          name={issue.assignee?.full_name}
                                          avatarUrl={issue.assignee?.avatar_url}
                                          size={24}
                                          className="border border-outline-variant"
                                        />
                                        <span className="max-w-[120px] truncate text-body-md text-on-surface-variant">
                                          {issue.assignee?.full_name ?? 'Unassigned'}
                                        </span>
                                      </div>
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Right Column: Your Next Actions */}
                <div className="flex flex-col gap-lg lg:col-span-4 min-w-0">
                  <div className="overflow-hidden rounded-lg border border-outline-variant bg-surface-container-lowest">
                    <div className="flex items-center justify-between gap-sm border-b border-outline-variant px-md py-md">
                      <div className="flex items-center gap-xs min-w-0">
                        {actionRequiredCount > 0 ? (
                          <Zap size={16} className="shrink-0 text-amber-700" />
                        ) : (
                          <CheckCircle2 size={16} className="shrink-0 text-emerald-700" />
                        )}
                        <h3 className="truncate text-headline-md font-semibold text-on-surface">
                          Your Next Actions
                        </h3>
                        <span
                          className={`rounded-full px-2 py-0.5 text-label-md font-semibold leading-none ${
                            actionRequiredCount > 0
                              ? 'bg-amber-500/15 text-amber-900'
                              : 'bg-surface-container text-on-surface-variant'
                          }`}
                        >
                          {actionRequiredCount > 0 ? `${actionRequiredCount} now` : myTasks.length}
                        </span>
                      </div>
                      <Link
                        to="/my-tasks"
                        className="shrink-0 text-body-md font-semibold text-primary hover:underline"
                      >
                        View All
                      </Link>
                    </div>

                    {myTasks.length === 0 ? (
                      <div className="p-lg text-center">
                        <CheckCircle2 size={24} className="mx-auto mb-xs text-emerald-700" />
                        <p className="text-body-md font-semibold text-on-surface">All caught up</p>
                        <p className="mt-1 text-body-md text-on-surface-variant">
                          No active assigned or reported issues in this project.
                        </p>
                      </div>
                    ) : (
                      <div className="divide-y divide-outline-variant">
                        {personalTasks.slice(0, 6).map((task) => {
                          const group = workGroup(task, user?.id ?? '', currentRole)
                          const hint = nextActionHint(task, user?.id ?? '', currentRole)
                          const dotClass =
                            hint.tone === 'urgent'
                              ? 'bg-rose-500'
                              : group === 'action'
                                ? 'bg-amber-500'
                                : group === 'progress'
                                  ? 'bg-sky-500'
                                  : 'bg-slate-400'
                          const rowTone =
                            hint.tone === 'urgent'
                              ? 'bg-rose-500/[0.03]'
                              : group === 'waiting'
                                ? 'bg-surface-container-low/60'
                                : ''

                          return (
                            <Link
                              key={task.id}
                              to={`/issues/${task.id}`}
                              className={`group flex items-start justify-between gap-sm p-md transition-colors hover:bg-surface-container-low ${rowTone}`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-xs">
                                  <span
                                    aria-hidden="true"
                                    className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`}
                                  />
                                  <span className="font-mono text-code-xs font-semibold text-primary">
                                    {currentProject?.key}-{task.issue_number}
                                  </span>
                                  <span className="inline-flex items-center gap-1 text-label-md text-on-surface-variant">
                                    <Clock size={12} />
                                    {timeAgo(task.updated_at)}
                                  </span>
                                </div>
                                <p className="mt-1 truncate text-body-md font-semibold text-on-surface transition-colors group-hover:text-primary">
                                  {task.title}
                                </p>
                                <div className="mt-1.5 flex items-center gap-xs">
                                  <span
                                    className={`inline-flex items-center rounded border px-sm py-0.5 text-label-md ${actionToneClass[hint.tone]}`}
                                  >
                                    {hint.label}
                                  </span>
                                </div>
                              </div>
                              <ChevronRight
                                size={16}
                                className="mt-1 shrink-0 text-on-surface-variant transition-all group-hover:translate-x-0.5 group-hover:text-primary"
                              />
                            </Link>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}

export default Dashboard
