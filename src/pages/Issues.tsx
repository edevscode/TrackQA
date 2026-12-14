import DeadlineSummary from '../components/DeadlineSummary'
import IssueListControls, { FilterSelect } from '../components/IssueListControls'
import { issueStatusLabels, matchesLifecycle, type IssueLifecycle } from '../lib/issueWork'
import { useIssueQueue } from '../hooks/useIssueQueue'
import { useDeadlineClock } from '../hooks/useDeadlineClock'
import { deadlineMode, type DeadlineFilter, type DeadlineSort } from '../lib/deadlines'
import LoadError from '../components/LoadError'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUp,
  ChevronUp,
  Equal,
  Plus,
  RefreshCw,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../components/Avatar'
import Sidebar from '../components/Sidebar'
import TopBar from '../components/TopBar'
import { useAuth } from '../contexts/AuthContext'
import { useProject } from '../contexts/ProjectContext'
import { useRealtimeSync } from '../hooks/useRealtimeSync'
import {
  fetchIssuesData,
  prefetchMyTasksData,
  queryCache,
  type IssueListItem,
} from '../lib/cache'
import { supabase } from '../lib/supabase'
import type { IssuePriority, IssueStatus } from '../lib/database.types'

const PAGE_SIZE = 12

const priorityConfig: Record<
  IssuePriority,
  { label: string; icon: typeof ChevronsUp; className: string }
> = {
  CRITICAL: { label: 'Critical', icon: ChevronsUp, className: 'text-rose-700' },
  HIGH: { label: 'High', icon: ChevronUp, className: 'text-amber-700' },
  MEDIUM: { label: 'Medium', icon: Equal, className: 'text-slate-700' },
  LOW: { label: 'Low', icon: ChevronDown, className: 'text-slate-600' },
}

const statusConfig: Record<
  IssueStatus,
  { label: string; badge: string; dot: string }
> = {
  OPEN: {
    label: issueStatusLabels.OPEN,
    badge: 'bg-surface-container border border-outline-variant text-on-surface-variant',
    dot: 'bg-slate-500',
  },
  IN_PROGRESS: {
    label: issueStatusLabels.IN_PROGRESS,
    badge: 'bg-sky-50 border border-sky-200 text-sky-900',
    dot: 'bg-sky-600',
  },
  FOR_TESTING: {
    label: issueStatusLabels.FOR_TESTING,
    badge: 'bg-indigo-50 border border-indigo-200 text-indigo-900 font-semibold',
    dot: 'bg-indigo-600',
  },
  PASSED: {
    label: issueStatusLabels.PASSED,
    badge: 'bg-emerald-50 border border-emerald-200 text-emerald-900',
    dot: 'bg-emerald-600',
  },
  FAILED: {
    label: issueStatusLabels.FAILED,
    badge: 'bg-rose-50 border border-rose-200 text-rose-900 font-semibold',
    dot: 'bg-rose-600',
  },
  DONE: {
    label: issueStatusLabels.DONE,
    badge: 'bg-emerald-500/10 border border-emerald-600/30 text-emerald-900 font-medium',
    dot: 'bg-emerald-600',
  },
}

type Member = { user_id: string; full_name: string | null }
type IssueRow = IssueListItem

function timeAgo(iso: string) {
  const diffMs = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days}d ago`
  return `${Math.floor(days / 7)}w ago`
}

function Issues() {
  const [loadError, setLoadError] = useState<string | null>(null)
  const navigate = useNavigate()
  const { user } = useAuth()
  const { currentProject, canReportIssues } = useProject()
  const minute = useDeadlineClock()
  const previousMinute = useRef(minute)
  const { state: queue, update, origin } = useIssueQueue('/issues', currentProject?.id ?? '')
  const { view: lifecycle, status: statusFilter, assignee: assigneeFilter, deadline: deadlineFilter,
    q: search, priority: priorityFilter, page } = queue
  const sortBy = queue.order as DeadlineSort
  const [issues, setIssues] = useState<IssueRow[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const requestVersion = useRef(0)

  const setPage = (value: number) => update({ page: value })
  const setSearch = (value: string) => update({ q: value }, true)
  const setPriorityFilter = (value: IssuePriority | '') => update({ priority: value })
  const setStatusFilter = (value: IssueStatus | '') => {
    update({ status: value, ...(value && !matchesLifecycle(value, lifecycle) ? { view: value === 'DONE' ? 'completed' : 'active' } : {}) })
  }
  const setAssigneeFilter = (value: string) => {
    update({ assignee: value })
  }
  const setLifecycle = (value: IssueLifecycle) => {
    update({ view: value })
  }
  const setSortBy = (value: DeadlineSort) => {
    update({ order: value })
  }
  const setDeadlineFilter = (value: DeadlineFilter) => {
    update({ deadline: value, ...(value === 'upcoming' ? { order: 'next' } : {}) })
  }

  useEffect(() => {
    if (!currentProject) return
    supabase
      .from('project_members')
      .select('user_id, profiles(full_name)')
      .eq('project_id', currentProject.id)
      .then(({ data }) => {
        setMembers(
          (data ?? []).map((m) => ({
            user_id: m.user_id,
            full_name: (m as unknown as { profiles: { full_name: string | null } }).profiles
              ?.full_name,
          })),
        )
      })
  }, [currentProject])

  const loadIssues = useCallback(
    async (forceRefresh = false) => {
      if (!currentProject) return

      const params = {
        page,
        pageSize: PAGE_SIZE,
        lifecycle,
        statusFilter,
        priorityFilter,
        assigneeFilter,
        search,
        deadlineFilter,
        sortBy,
      }

      const cacheKey = `issues:${currentProject.id}:${JSON.stringify({
        page,
        pageSize: PAGE_SIZE,
        lifecycle,
        statusFilter: statusFilter || '',
        priorityFilter: priorityFilter || '',
        assigneeFilter: assigneeFilter || '',
        search: search.trim(),
        deadlineFilter,
        sortBy,
      })}`

      const hasCached = !forceRefresh && Boolean(queryCache.get(cacheKey))
      if (forceRefresh) {
        setRefreshing(true)
      } else if (!hasCached) {
        setLoading(true)
      }

      setLoadError(null)
      const version = ++requestVersion.current
      try {
        const [res] = await Promise.all([
          fetchIssuesData(currentProject.id, params, { forceRefresh }),
          forceRefresh ? new Promise((r) => setTimeout(r, 500)) : Promise.resolve(),
        ])
        if (version !== requestVersion.current) return
        const lastPage = Math.max(1, Math.ceil(res.totalCount / PAGE_SIZE))
        if (page > lastPage) { update({ page: lastPage }, true); return }
        setIssues(res.issues)
        setTotalCount(res.totalCount)
      } catch {
        if (version === requestVersion.current) setLoadError('Unable to load data. Check your connection and retry.')
      } finally {
        if (version === requestVersion.current) { setLoading(false); setRefreshing(false) }
      }

      if (user?.id) {
        prefetchMyTasksData(currentProject.id, user.id)
      }
    },
    [currentProject, user, page, statusFilter, priorityFilter, assigneeFilter, search, deadlineFilter, sortBy, lifecycle, update],
  )

  useEffect(() => {
    const clockChanged = previousMinute.current !== minute
    previousMinute.current = minute
    void loadIssues(clockChanged)
  }, [loadIssues, minute])

  useRealtimeSync({
    projectId: currentProject?.id,
    userId: user?.id,
    onRefresh: () => loadIssues(true),
  })

  const clearFilters = () => {
    update({ q: '', priority: '', status: '', assignee: '', deadline: '', order: 'newest' })
  }

  const hasFilters = Boolean(search || statusFilter || priorityFilter || assigneeFilter || deadlineFilter)
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const rangeStart = totalCount === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const rangeEnd = Math.min(page * PAGE_SIZE, totalCount)

  const pageNumbers = useMemo(() => {
    const nums = new Set<number>([1, totalPages, page, page - 1, page + 1])
    return [...nums].filter((n) => n >= 1 && n <= totalPages).sort((a, b) => a - b)
  }, [page, totalPages])

  return (
    <div className="flex min-h-screen bg-surface">
      <Sidebar />

      <div className="flex flex-1 flex-col min-w-0">
        <TopBar />

        <main className="flex-1 px-md py-md lg:px-lg lg:py-lg">
          <LoadError message={loadError} onRetry={() => void loadIssues(true)} />
          {/* Header Bar */}
          <div className="mb-md flex flex-col gap-sm sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-xs min-w-0">
                <span className="shrink-0 rounded bg-primary-fixed px-xs py-0.5 font-mono text-code-xs font-semibold text-on-primary-fixed">
                  {currentProject?.key ?? 'QA'}
                </span>
                <h1 className="truncate text-headline-lg font-bold tracking-tight text-on-surface xl:text-headline-xl">
                  Issue Backlog
                </h1>
              </div>
              <p className="mt-xs text-body-md text-on-surface-variant">
                Track open bugs, QA verification, and completed fixes.
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-xs sm:gap-sm">
              <button
                type="button"
                onClick={() => loadIssues(true)}
                disabled={refreshing}
                title="Refresh issues list"
                aria-label="Refresh issues list"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-outline-variant bg-surface-container-lowest text-on-surface-variant transition-colors hover:border-outline hover:bg-surface-container hover:text-primary active:scale-95 disabled:opacity-50"
              >
                <RefreshCw
                  size={16}
                  className={refreshing ? 'animate-spin text-primary' : ''}
                />
              </button>
              {canReportIssues && (
                <button
                  type="button"
                  onClick={() => navigate('/issues/new')}
                  className="inline-flex h-9 shrink-0 items-center gap-xs whitespace-nowrap rounded-md bg-primary px-md text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors lg:hidden"
                >
                  <Plus size={16} className="shrink-0" />
                  <span>Report Issue</span>
                </button>
              )}
            </div>
          </div>

          <IssueListControls lifecycle={lifecycle} onLifecycleChange={setLifecycle} search={search} onSearchChange={setSearch}
            filterCount={[statusFilter, priorityFilter, assigneeFilter, deadlineFilter].filter(Boolean).length}
            summary={[
              statusFilter ? statusConfig[statusFilter].label : '',
              priorityFilter ? `${priorityConfig[priorityFilter].label} priority` : '',
              assigneeFilter === 'unassigned' ? 'Unassigned' : assigneeFilter ? `Assigned to ${members.find((member) => member.user_id === assigneeFilter)?.full_name ?? 'selected member'}` : '',
              deadlineFilter === 'upcoming' ? 'Due soon' : deadlineFilter === 'overdue' ? 'Resolution overdue' : deadlineFilter === 'missed' ? 'Missed stage targets' : '',
            ].filter(Boolean).join(' / ')} hasFilters={hasFilters} onClear={clearFilters}>
            {lifecycle !== 'completed' && <FilterSelect label="Status" value={statusFilter} onChange={(value) => setStatusFilter(value as IssueStatus | '')}>
              <option value="">Any status</option>
              {(Object.keys(statusConfig) as IssueStatus[]).filter((status) => matchesLifecycle(status, lifecycle)).map((status) => <option key={status} value={status}>{statusConfig[status].label}</option>)}
            </FilterSelect>}
            <FilterSelect label="Priority" value={priorityFilter} onChange={(value) => setPriorityFilter(value as IssuePriority | '')}>
              <option value="">Any priority</option>
              {(Object.keys(priorityConfig) as IssuePriority[]).map((priority) => <option key={priority} value={priority}>{priorityConfig[priority].label}</option>)}
            </FilterSelect>
            <FilterSelect label="Assignee" value={assigneeFilter} onChange={setAssigneeFilter}>
              <option value="">Anyone</option><option value="unassigned">Unassigned</option>
              {members.map((member) => <option key={member.user_id} value={member.user_id}>{member.full_name ?? 'Unnamed'}</option>)}
            </FilterSelect>
            {lifecycle !== 'completed' && <>
              <FilterSelect label="Deadline" value={deadlineFilter} onChange={(value) => setDeadlineFilter(value as DeadlineFilter)}>
                <option value="">Any deadline</option><option value="upcoming">Due soon (next 7 days)</option><option value="overdue">Resolution overdue</option><option value="missed">Missed stage targets</option>
              </FilterSelect>
              <FilterSelect label="Sort by" value={sortBy} onChange={(value) => setSortBy(value as DeadlineSort)}>
                <option value="newest">Newest first</option><option value="next">Nearest pending deadline</option><option value="deadline">Nearest resolution deadline</option>
              </FilterSelect>
            </>}
          </IssueListControls>

          {/* Table Container */}
          <div className="rounded-lg border border-outline-variant bg-surface-container-lowest overflow-hidden">
            {loading ? (
              <div className="p-xl text-center text-body-lg text-on-surface-variant">
                Loading issue backlog…
              </div>
            ) : issues.length === 0 ? (
              <div className="flex min-h-[360px] flex-col items-center justify-center p-xl text-center">
                <p className="text-body-lg text-on-surface-variant">
                  {hasFilters
                    ? 'No issues match the selected filter criteria.'
                    : lifecycle === 'active' ? 'No active issues. Completed history is available in Completed.' : lifecycle === 'completed' ? 'No completed issues yet. Passed issues stay Active until closed.' : 'No issues logged for this project yet.'}
                </p>
              </div>
            ) : (
              <>
                {/* Mobile Scannable List */}
                <div className="divide-y divide-outline-variant md:hidden">
                  {issues.map((issue) => {
                    const status = statusConfig[issue.status]
                    const priority = priorityConfig[issue.priority]
                    const PriorityIcon = priority.icon
                    const resolved = issue.status === 'DONE'
                    const hasDeadline = deadlineMode(issue) !== 'none'

                    return (
                      <div
                        key={issue.id}
                        onClick={() => navigate(`/issues/${issue.id}`, { state: { queueReturn: origin } })}
                        className={`cursor-pointer p-md transition-colors ${
                          issue.status === 'FAILED'
                            ? 'bg-rose-500/[0.04] hover:bg-rose-500/[0.08]'
                            : resolved
                              ? 'bg-surface-container-low/50 hover:bg-surface-container-low'
                              : 'hover:bg-surface-container-low'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-sm">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-xs">
                              <span
                                className={`font-mono text-code-xs font-semibold ${
                                  resolved ? 'text-on-surface-variant line-through' : 'text-primary'
                                }`}
                              >
                                {currentProject?.key}-{issue.issue_number}
                              </span>
                              <span className={`inline-flex items-center gap-0.5 text-label-md font-medium ${priority.className}`}>
                                <PriorityIcon size={13} />
                                {priority.label}
                              </span>
                            </div>
                            <p
                              className={`mt-xs text-body-md font-medium leading-snug ${
                                resolved ? 'text-on-surface-variant line-through' : 'text-on-surface'
                              }`}
                            >
                              {issue.title}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 inline-flex items-center gap-xs rounded-full px-sm py-0.5 text-label-md ${status.badge}`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
                            {status.label}
                          </span>
                        </div>

                        {hasDeadline && (
                          <div className="mt-xs">
                            <DeadlineSummary issue={issue} compact />
                          </div>
                        )}

                        <div className="mt-sm flex items-center justify-between gap-sm text-label-md text-on-surface-variant">
                          <div className="flex min-w-0 items-center gap-xs">
                            {issue.assignee ? (
                              <>
                                <Avatar
                                  name={issue.assignee.full_name}
                                  avatarUrl={issue.assignee.avatar_url}
                                  size={20}
                                  className="shrink-0 border border-outline-variant"
                                />
                                <span className="truncate text-on-surface">
                                  {issue.assignee.full_name ?? 'Unnamed'}
                                </span>
                              </>
                            ) : (
                              <span className="italic">Unassigned</span>
                            )}
                          </div>
                          <span className="shrink-0">{timeAgo(issue.updated_at)}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Desktop Calm 5-Column Table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-outline-variant bg-surface-container-low text-label-md font-semibold text-on-surface-variant">
                        <th className="px-md py-sm">Issue</th>
                        <th className="px-md py-sm">Status</th>
                        <th className="px-md py-sm">Priority</th>
                        <th className="px-md py-sm">Assignee</th>
                        <th className="px-md py-sm text-right">Updated &amp; schedule</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant">
                      {issues.map((issue) => {
                        const status = statusConfig[issue.status]
                        const priority = priorityConfig[issue.priority]
                        const PriorityIcon = priority.icon
                        const resolved = issue.status === 'DONE'
                        const hasDeadline = deadlineMode(issue) !== 'none'

                        return (
                          <tr
                            key={issue.id}
                            onClick={() => navigate(`/issues/${issue.id}`, { state: { queueReturn: origin } })}
                            className={`cursor-pointer transition-colors group ${
                              issue.status === 'FAILED'
                                ? 'bg-rose-500/[0.04] hover:bg-rose-500/[0.08]'
                                : resolved
                                  ? 'bg-surface-container-low/50 hover:bg-surface-container-low'
                                  : 'hover:bg-surface-container-low'
                            }`}
                          >
                            <td className="px-md py-sm align-top">
                              <div className="min-w-0">
                                <div className="flex items-baseline gap-xs">
                                  <span
                                    className={`shrink-0 font-mono text-code-xs font-semibold ${
                                      resolved
                                        ? 'text-on-surface-variant line-through'
                                        : 'text-primary group-hover:underline'
                                    }`}
                                  >
                                    {currentProject?.key}-{issue.issue_number}
                                  </span>
                                  <span
                                    title={issue.title}
                                    className={`line-clamp-1 text-body-md font-medium ${
                                      resolved
                                        ? 'text-on-surface-variant line-through'
                                        : 'text-on-surface group-hover:text-primary'
                                    } transition-colors`}
                                  >
                                    {issue.title}
                                  </span>
                                </div>
                                {issue.reporter?.full_name && (
                                  <p className="mt-0.5 text-label-md text-on-surface-variant">
                                    Reported by {issue.reporter.full_name}
                                  </p>
                                )}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-md py-sm align-top">
                              <span
                                className={`inline-flex items-center gap-xs rounded-full px-sm py-0.5 text-label-md ${status.badge}`}
                              >
                                <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
                                {status.label}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-md py-sm align-top">
                              <span
                                className={`inline-flex items-center gap-xs text-body-md font-medium ${priority.className}`}
                              >
                                <PriorityIcon size={15} />
                                {priority.label}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-md py-sm align-top">
                              {issue.assignee ? (
                                <div className="flex items-center gap-xs">
                                  <Avatar
                                    name={issue.assignee.full_name}
                                    avatarUrl={issue.assignee.avatar_url}
                                    size={24}
                                    className="shrink-0 border border-outline-variant"
                                  />
                                  <span className="max-w-[140px] truncate text-body-md text-on-surface">
                                    {issue.assignee.full_name ?? 'Unnamed'}
                                  </span>
                                </div>
                              ) : (
                                <span className="text-body-md italic text-on-surface-variant">
                                  Unassigned
                                </span>
                              )}
                            </td>
                            <td className="px-md py-sm text-right align-top">
                              <div className="inline-flex flex-col items-end text-right">
                                <span className="whitespace-nowrap text-body-md text-on-surface-variant">
                                  {timeAgo(issue.updated_at)}
                                </span>
                                {hasDeadline && (
                                  <div className="mt-0.5 text-right">
                                    <DeadlineSummary issue={issue} compact />
                                  </div>
                                )}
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

            {/* Pagination Controls */}
            {totalCount > 0 && (
              <div className="flex flex-col gap-sm border-t border-outline-variant px-lg py-md sm:flex-row sm:items-center sm:justify-between bg-surface-container-low">
                <p className="text-body-md text-on-surface-variant">
                  Showing <strong className="font-mono text-on-surface">{rangeStart}</strong> to{' '}
                  <strong className="font-mono text-on-surface">{rangeEnd}</strong> of{' '}
                  <strong className="font-mono text-on-surface">{totalCount}</strong> issues
                </p>
                <div className="flex items-center gap-xs">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage(Math.max(1, page - 1))}
                    title="Previous page"
                    aria-label="Previous page"
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container transition-colors disabled:opacity-40"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  {pageNumbers.map((n, i) => (
                    <span key={n} className="flex items-center gap-xs">
                      {i > 0 && pageNumbers[i - 1] !== n - 1 && (
                        <span className="px-xs text-on-surface-variant">…</span>
                      )}
                      <button
                        type="button"
                        onClick={() => setPage(n)}
                        className={`flex h-8 min-w-8 items-center justify-center rounded-md px-sm text-body-md font-semibold transition-colors ${
                          n === page
                            ? 'bg-primary text-on-primary'
                            : 'border border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container'
                        }`}
                      >
                        {n}
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage(Math.min(totalPages, page + 1))}
                    title="Next page"
                    aria-label="Next page"
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container transition-colors disabled:opacity-40"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}

export default Issues
