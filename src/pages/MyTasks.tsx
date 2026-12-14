import DeadlineSummary from '../components/DeadlineSummary'
import IssueListControls, { FilterSelect } from '../components/IssueListControls'
import {
  issueStatusLabels,
  matchesLifecycle,
  nextActionHint,
  workGroup,
  workGroupOrder,
  workGroups,
  type ActionHintTone,
  type IssueLifecycle,
  type WorkGroup,
} from '../lib/issueWork'
import { useIssueQueue } from '../hooks/useIssueQueue'
import {
  deadlineState,
  compareResolutionDates,
  comparePendingDeadlines,
  type DeadlineFilter,
} from '../lib/deadlines'
import { useDeadlineClock } from '../hooks/useDeadlineClock'
import LoadError from '../components/LoadError'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsUp,
  Clock,
  Equal,
  Hourglass,
  PlayCircle,
  Zap,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Sidebar from '../components/Sidebar'
import TopBar from '../components/TopBar'
import { useAuth } from '../contexts/AuthContext'
import { useProject } from '../contexts/ProjectContext'
import { useRealtimeSync } from '../hooks/useRealtimeSync'
import {
  fetchMyTasksData,
  prefetchMembersData,
  queryCache,
  type MyTasksItem,
} from '../lib/cache'
import type { IssuePriority, IssueStatus } from '../lib/database.types'

type TaskRow = MyTasksItem

const statusOptions: { value: IssueStatus | ''; label: string; dot: string }[] = [
  { value: '', label: 'All Statuses', dot: 'bg-outline' },
  { value: 'OPEN', label: issueStatusLabels.OPEN, dot: 'bg-slate-400' },
  { value: 'IN_PROGRESS', label: issueStatusLabels.IN_PROGRESS, dot: 'bg-sky-500' },
  { value: 'FOR_TESTING', label: issueStatusLabels.FOR_TESTING, dot: 'bg-indigo-500' },
  { value: 'PASSED', label: issueStatusLabels.PASSED, dot: 'bg-emerald-500' },
  { value: 'FAILED', label: issueStatusLabels.FAILED, dot: 'bg-rose-500' },
  { value: 'DONE', label: issueStatusLabels.DONE, dot: 'bg-emerald-600' },
]

const priorityOptions: {
  value: IssuePriority | ''
  label: string
  icon: typeof ChevronsUp
  color: string
}[] = [
  { value: '', label: 'All Priorities', icon: Equal, color: 'text-outline' },
  { value: 'CRITICAL', label: 'Critical', icon: ChevronsUp, color: 'text-rose-600' },
  { value: 'HIGH', label: 'High', icon: ChevronUp, color: 'text-amber-600' },
  { value: 'MEDIUM', label: 'Medium', icon: Equal, color: 'text-outline' },
  { value: 'LOW', label: 'Low', icon: ChevronDown, color: 'text-outline' },
]

type SortOption =
  | 'next_deadline_asc'
  | 'deadline_asc'
  | 'updated_desc'
  | 'updated_asc'
  | 'number_desc'
  | 'number_asc'
  | 'priority_desc'

const sortOptions: { value: SortOption; label: string }[] = [
  { value: 'next_deadline_asc', label: 'Nearest pending target' },
  { value: 'deadline_asc', label: 'Nearest resolution deadline' },
  { value: 'updated_desc', label: 'Recently Updated' },
  { value: 'updated_asc', label: 'Oldest Updated' },
  { value: 'number_desc', label: 'Issue # (Highest)' },
  { value: 'number_asc', label: 'Issue # (Lowest)' },
  { value: 'priority_desc', label: 'Priority (Critical first)' },
]

const statusConfig: Record<
  IssueStatus,
  { label: string; dotClass: string; badgeClass: string }
> = {
  OPEN: {
    label: issueStatusLabels.OPEN,
    dotClass: 'bg-slate-400',
    badgeClass: 'border-outline-variant bg-surface-container-low text-on-surface-variant',
  },
  IN_PROGRESS: {
    label: issueStatusLabels.IN_PROGRESS,
    dotClass: 'bg-sky-500',
    badgeClass: 'border-sky-600/30 bg-sky-500/10 text-sky-900',
  },
  FOR_TESTING: {
    label: issueStatusLabels.FOR_TESTING,
    dotClass: 'bg-indigo-500',
    badgeClass: 'border-indigo-600/30 bg-indigo-500/10 text-indigo-900',
  },
  PASSED: {
    label: issueStatusLabels.PASSED,
    dotClass: 'bg-emerald-500',
    badgeClass: 'border-emerald-600/30 bg-emerald-500/10 text-emerald-900',
  },
  FAILED: {
    label: issueStatusLabels.FAILED,
    dotClass: 'bg-rose-500',
    badgeClass: 'border-rose-600/30 bg-rose-500/10 text-rose-900',
  },
  DONE: {
    label: issueStatusLabels.DONE,
    dotClass: 'bg-emerald-600',
    badgeClass: 'border-emerald-600/25 bg-emerald-500/10 text-emerald-900',
  },
}

const priorityConfig: Record<
  IssuePriority,
  {
    label: string
    icon: typeof ChevronsUp
    iconClass: string
    textClass: string
    weight: number
  }
> = {
  CRITICAL: {
    label: 'Critical',
    icon: ChevronsUp,
    iconClass: 'text-rose-600',
    textClass: 'text-rose-800 font-semibold',
    weight: 4,
  },
  HIGH: {
    label: 'High',
    icon: ChevronUp,
    iconClass: 'text-amber-700',
    textClass: 'text-amber-800 font-medium',
    weight: 3,
  },
  MEDIUM: {
    label: 'Medium',
    icon: Equal,
    iconClass: 'text-on-surface-variant',
    textClass: 'text-on-surface-variant',
    weight: 2,
  },
  LOW: {
    label: 'Low',
    icon: ChevronDown,
    iconClass: 'text-on-surface-variant',
    textClass: 'text-on-surface-variant',
    weight: 1,
  },
}

const actionToneClass: Record<ActionHintTone, string> = {
  urgent: 'border-rose-600/35 bg-rose-500/12 text-rose-900 font-semibold',
  action: 'border-primary/25 bg-primary-fixed text-on-primary-fixed font-semibold',
  progress: 'border-sky-600/30 bg-sky-500/10 text-sky-900 font-medium',
  waiting: 'border-outline-variant bg-surface-container text-on-surface-variant font-medium',
  done: 'border-emerald-600/25 bg-emerald-500/10 text-emerald-900 font-medium',
}

const groupVisuals: Record<
  WorkGroup,
  {
    icon: typeof Zap
    iconClass: string
    countClass: string
    containerClass: string
    rowSurface: string
  }
> = {
  action: {
    icon: Zap,
    iconClass: 'text-amber-700',
    countClass: 'bg-amber-500/15 text-amber-900',
    containerClass: 'border-outline-variant bg-surface-container-lowest shadow-raised',
    rowSurface: 'hover:bg-surface-container-low/80',
  },
  progress: {
    icon: PlayCircle,
    iconClass: 'text-sky-700',
    countClass: 'bg-sky-500/15 text-sky-900',
    containerClass: 'border-outline-variant bg-surface-container-lowest',
    rowSurface: 'hover:bg-surface-container-low/80',
  },
  waiting: {
    icon: Hourglass,
    iconClass: 'text-on-surface-variant',
    countClass: 'bg-surface-container text-on-surface-variant',
    containerClass: 'border-outline-variant bg-surface-container-low/60',
    rowSurface: 'hover:bg-surface-container-lowest',
  },
  completed: {
    icon: CheckCircle2,
    iconClass: 'text-emerald-700',
    countClass: 'bg-emerald-500/15 text-emerald-900',
    containerClass: 'border-outline-variant bg-surface-container-low/40',
    rowSurface: 'hover:bg-surface-container-lowest',
  },
}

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

function MyTasks() {
  const [loadError, setLoadError] = useState<string | null>(null)
  const { user } = useAuth()
  const { currentProject, currentRole } = useProject()
  const { state: queue, update, origin } = useIssueQueue('/my-tasks', currentProject?.id ?? '')
  const {
    view: lifecycle,
    scope: tab,
    status: statusFilter,
    priority: priorityFilter,
    q: searchQuery,
    deadline: deadlineFilter,
    page,
  } = queue
  const sortBy = queue.order as SortOption
  const minute = useDeadlineClock()
  const [tasks, setTasks] = useState<TaskRow[]>([])
  const [loading, setLoading] = useState(true)
  const requestVersion = useRef(0)
  const loadedScope = useRef('')
  const setPage = (value: number) => update({ page: value })
  const setSearchQuery = (value: string) => update({ q: value }, true)
  const setStatusFilter = (value: IssueStatus | '') => update({ status: value })
  const setPriorityFilter = (value: IssuePriority | '') => update({ priority: value })
  const setSortBy = (value: SortOption) => update({ order: value })
  const setTab = (value: 'mine' | 'assigned' | 'reported') => update({ scope: value })
  const setLifecycle = (value: IssueLifecycle) => {
    update({
      view: value,
      status: '',
      deadline: '',
      ...(value === 'completed' ? { order: 'updated_desc' } : {}),
    })
  }

  const loadTasks = useCallback(
    async (forceRefresh = false) => {
      if (!currentProject || !user) return

      const cacheKey = `mytasks:${currentProject.id}:${user.id}:${tab}:${lifecycle}`
      const hasCached = !forceRefresh && queryCache.get(cacheKey)

      if (!hasCached) {
        setLoading(true)
      }

      setLoadError(null)
      const version = ++requestVersion.current
      try {
        const data = await fetchMyTasksData(currentProject.id, user.id, tab, {
          forceRefresh,
          lifecycle,
        })
        if (version !== requestVersion.current) return
        loadedScope.current = cacheKey
        setTasks(data)
      } catch {
        if (version === requestVersion.current)
          setLoadError('Unable to load data. Check your connection and retry.')
      } finally {
        if (version === requestVersion.current) setLoading(false)
      }

      // Prefetch Members page while on My Tasks
      prefetchMembersData(currentProject.id)
    },
    [currentProject, user, tab, lifecycle],
  )

  useEffect(() => {
    loadTasks()
  }, [loadTasks, minute])

  useRealtimeSync({
    projectId: currentProject?.id,
    userId: user?.id,
    onRefresh: () => loadTasks(true),
  })

  // Filter and sort tasks
  const filteredTasks = useMemo(() => {
    let list = tasks.filter(
      (task) =>
        matchesLifecycle(task.status, lifecycle) &&
        (tab === 'mine'
          ? task.assignee_id === user?.id || task.reporter_id === user?.id
          : tab === 'assigned'
            ? task.assignee_id === user?.id
            : task.reporter_id === user?.id),
    )

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim()
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          `${currentProject?.key}-${t.issue_number}`.toLowerCase().includes(q) ||
          String(t.issue_number).includes(q),
      )
    }

    if (statusFilter) {
      list = list.filter((t) => t.status === statusFilter)
    }

    if (priorityFilter) {
      list = list.filter((t) => t.priority === priorityFilter)
    }

    if (deadlineFilter) {
      list = list.filter((task) => {
        const state = deadlineState(task, new Date(minute * 60_000 + 1))
        return deadlineFilter === 'upcoming'
          ? state.dueSoon
          : deadlineFilter === 'overdue'
            ? state.overdue
            : task.status !== 'DONE' && state.missedStage
      })
    }
    list.sort((a, b) => {
      const groupOrder =
        workGroupOrder(a, user?.id ?? '', currentRole) -
        workGroupOrder(b, user?.id ?? '', currentRole)
      if (groupOrder) return groupOrder
      switch (sortBy) {
        case 'next_deadline_asc':
          return comparePendingDeadlines(a, b) || b.issue_number - a.issue_number
        case 'deadline_asc':
          return compareResolutionDates(a, b) || b.issue_number - a.issue_number
        case 'updated_asc':
          return new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime()
        case 'number_desc':
          return b.issue_number - a.issue_number
        case 'number_asc':
          return a.issue_number - b.issue_number
        case 'priority_desc':
          return priorityConfig[b.priority].weight - priorityConfig[a.priority].weight
        case 'updated_desc':
        default:
          return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
      }
    })

    return list
  }, [
    tasks,
    searchQuery,
    statusFilter,
    priorityFilter,
    sortBy,
    currentProject?.key,
    deadlineFilter,
    minute,
    lifecycle,
    tab,
    user?.id,
    currentRole,
  ])

  const groupCounts = useMemo(() => {
    const counts: Record<WorkGroup, number> = { action: 0, progress: 0, waiting: 0, completed: 0 }
    for (const task of filteredTasks) {
      counts[workGroup(task, user?.id ?? '', currentRole)] += 1
    }
    return counts
  }, [filteredTasks, user?.id, currentRole])

  const lifecycleCounts = useMemo<Partial<Record<IssueLifecycle, number>>>(() => {
    if (lifecycle === 'all') {
      const completed = filteredTasks.filter((t) => t.status === 'DONE').length
      const active = filteredTasks.length - completed
      return { active, completed, all: filteredTasks.length }
    }
    return { [lifecycle]: filteredTasks.length }
  }, [filteredTasks, lifecycle])

  const pageSize = 12
  const totalPages = Math.max(1, Math.ceil(filteredTasks.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  useEffect(() => {
    if (
      !loading &&
      !loadError &&
      page > totalPages &&
      loadedScope.current === `mytasks:${currentProject?.id}:${user?.id}:${tab}:${lifecycle}`
    ) {
      update({ page: totalPages }, true)
    }
  }, [loading, loadError, page, totalPages, currentProject?.id, user?.id, tab, lifecycle, update])
  const pageTasks = filteredTasks.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const groupedTasks = workGroups
    .map((group) => ({
      ...group,
      tasks: pageTasks.filter((task) => workGroup(task, user?.id ?? '', currentRole) === group.key),
    }))
    .filter((group) => group.tasks.length)

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    Boolean(statusFilter) ||
    Boolean(priorityFilter) ||
    Boolean(deadlineFilter) ||
    tab !== 'mine'

  const clearFilters = () => {
    update({ q: '', priority: '', status: '', deadline: '', scope: 'mine', order: 'updated_desc' })
  }

  const selectedStatusLabel =
    statusOptions.find((o) => o.value === statusFilter)?.label || 'Status'
  const selectedPriorityLabel =
    priorityOptions.find((o) => o.value === priorityFilter)?.label || 'Priority'
  const now = new Date(minute * 60_000 + 1)

  return (
    <div className="flex min-h-screen bg-surface">
      <Sidebar />

      <div className="flex flex-1 flex-col min-w-0">
        <TopBar />

        <main className="mx-auto w-full max-w-[1160px] flex-1 px-md py-md lg:px-lg lg:py-lg">
          <LoadError message={loadError} onRetry={() => void loadTasks(true)} />

          {/* Calm Page Header */}
          <div className="mb-md flex flex-col gap-sm sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="text-headline-xl font-bold tracking-tight text-on-surface">
                My Tasks
              </h1>
              <p className="mt-xs text-body-md text-on-surface-variant">
                Ordered by what needs your action first, followed by in-progress and waiting items.
              </p>
            </div>
            {!loading && lifecycle === 'active' && groupCounts.action === 0 && filteredTasks.length > 0 && (
              <span className="inline-flex items-center gap-1.5 self-start rounded-full border border-emerald-600/30 bg-emerald-500/10 px-sm py-1 text-body-md font-medium text-emerald-900 sm:self-auto">
                <CheckCircle2 size={15} />
                Nothing urgent waiting on you
              </span>
            )}
          </div>

          {/* Focus Summary Strip (Pre-attentive orientation: Do Now vs In Progress vs Waiting vs Done) */}
          {!loading && (
            <section
              aria-label="Task focus summary"
              className={`mb-md grid gap-sm ${
                lifecycle === 'completed'
                  ? 'grid-cols-1'
                  : lifecycle === 'all'
                    ? 'grid-cols-2 lg:grid-cols-4'
                    : 'grid-cols-1 sm:grid-cols-3'
              }`}
            >
              {lifecycle !== 'completed' ? (
                <>
                  <div
                    className={`rounded-lg border px-md py-sm transition-colors ${
                      groupCounts.action > 0
                        ? 'border-amber-600/35 bg-amber-500/10'
                        : 'border-outline-variant bg-surface-container-low'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-xs">
                      <span
                        className={`inline-flex items-center gap-1.5 text-body-md font-semibold ${
                          groupCounts.action > 0 ? 'text-amber-900' : 'text-on-surface'
                        }`}
                      >
                        <Zap size={15} />
                        Do now
                      </span>
                      <strong
                        className={`font-mono text-headline-md font-bold ${
                          groupCounts.action > 0 ? 'text-amber-900' : 'text-on-surface-variant'
                        }`}
                      >
                        {groupCounts.action}
                      </strong>
                    </div>
                    <p className="mt-0.5 text-label-md text-on-surface-variant">
                      {groupCounts.action > 0
                        ? 'Start, fix, verify, or close'
                        : 'All clear for now'}
                    </p>
                  </div>

                  <div
                    className={`rounded-lg border px-md py-sm transition-colors ${
                      groupCounts.progress > 0
                        ? 'border-sky-600/30 bg-sky-500/10'
                        : 'border-outline-variant bg-surface-container-low'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-xs">
                      <span
                        className={`inline-flex items-center gap-1.5 text-body-md font-semibold ${
                          groupCounts.progress > 0 ? 'text-sky-900' : 'text-on-surface'
                        }`}
                      >
                        <PlayCircle size={15} />
                        In progress
                      </span>
                      <strong
                        className={`font-mono text-headline-md font-bold ${
                          groupCounts.progress > 0 ? 'text-sky-900' : 'text-on-surface-variant'
                        }`}
                      >
                        {groupCounts.progress}
                      </strong>
                    </div>
                    <p className="mt-0.5 text-label-md text-on-surface-variant">
                      Active development on your plate
                    </p>
                  </div>

                  <div className="rounded-lg border border-outline-variant bg-surface-container-low px-md py-sm">
                    <div className="flex items-center justify-between gap-xs">
                      <span className="inline-flex items-center gap-1.5 text-body-md font-semibold text-on-surface">
                        <Hourglass size={15} className="text-on-surface-variant" />
                        Waiting on others
                      </span>
                      <strong className="font-mono text-headline-md font-bold text-on-surface-variant">
                        {groupCounts.waiting}
                      </strong>
                    </div>
                    <p className="mt-0.5 text-label-md text-on-surface-variant">
                      No action needed from you yet
                    </p>
                  </div>

                  {lifecycle === 'all' && (
                    <div className="rounded-lg border border-emerald-600/30 bg-emerald-500/10 px-md py-sm">
                      <div className="flex items-center justify-between gap-xs">
                        <span className="inline-flex items-center gap-1.5 text-body-md font-semibold text-emerald-900">
                          <CheckCircle2 size={15} />
                          Completed
                        </span>
                        <strong className="font-mono text-headline-md font-bold text-emerald-900">
                          {groupCounts.completed}
                        </strong>
                      </div>
                      <p className="mt-0.5 text-label-md text-on-surface-variant">
                        {filteredTasks.length > 0
                          ? `${Math.round((groupCounts.completed / filteredTasks.length) * 100)}% of shown items closed`
                          : 'Closed history'}
                      </p>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-sm rounded-lg border border-emerald-600/30 bg-emerald-500/10 px-md py-sm">
                  <div className="flex items-center gap-sm">
                    <CheckCircle2 size={18} className="shrink-0 text-emerald-700" />
                    <div>
                      <p className="text-body-md font-semibold text-emerald-900">
                        {filteredTasks.length} completed {filteredTasks.length === 1 ? 'task' : 'tasks'}
                      </p>
                      <p className="text-body-md text-on-surface-variant">
                        Closed issues preserved with their verification notes and evidence.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLifecycle('active')}
                    className="shrink-0 text-body-md font-semibold text-primary hover:underline"
                  >
                    View active work →
                  </button>
                </div>
              )}
            </section>
          )}

          <IssueListControls
            lifecycle={lifecycle}
            onLifecycleChange={setLifecycle}
            lifecycleCounts={lifecycleCounts}
            search={searchQuery}
            onSearchChange={setSearchQuery}
            filterCount={
              [statusFilter, priorityFilter, deadlineFilter, tab !== 'mine' ? tab : ''].filter(
                Boolean,
              ).length
            }
            summary={[
              tab === 'assigned' ? 'Assigned to me' : tab === 'reported' ? 'Reported by me' : '',
              statusFilter ? selectedStatusLabel : '',
              priorityFilter ? `${selectedPriorityLabel} priority` : '',
              deadlineFilter === 'upcoming'
                ? 'Due soon'
                : deadlineFilter === 'overdue'
                  ? 'Resolution overdue'
                  : deadlineFilter === 'missed'
                    ? 'Missed stage targets'
                    : '',
            ]
              .filter(Boolean)
              .join(' / ')}
            hasFilters={hasActiveFilters}
            onClear={clearFilters}
          >
            <FilterSelect
              label="Responsibility"
              value={tab}
              onChange={(value) => setTab(value as 'mine' | 'assigned' | 'reported')}
            >
              <option value="mine">My work</option>
              <option value="assigned">Assigned to me</option>
              <option value="reported">Reported by me</option>
            </FilterSelect>
            {lifecycle !== 'completed' && (
              <FilterSelect
                label="Status"
                value={statusFilter}
                onChange={(value) => setStatusFilter(value as IssueStatus | '')}
              >
                {statusOptions
                  .filter((option) => !option.value || matchesLifecycle(option.value, lifecycle))
                  .map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
              </FilterSelect>
            )}
            <FilterSelect
              label="Priority"
              value={priorityFilter}
              onChange={(value) => setPriorityFilter(value as IssuePriority | '')}
            >
              {priorityOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </FilterSelect>
            {lifecycle !== 'completed' && (
              <FilterSelect
                label="Deadline"
                value={deadlineFilter}
                onChange={(value) =>
                  update({
                    deadline: value as DeadlineFilter,
                    ...(value === 'upcoming' ? { order: 'next_deadline_asc' } : {}),
                  })
                }
              >
                <option value="">Any deadline</option>
                <option value="upcoming">Due soon (next 7 days)</option>
                <option value="overdue">Resolution overdue</option>
                <option value="missed">Missed stage targets</option>
              </FilterSelect>
            )}
            <FilterSelect
              label="Sort by"
              value={sortBy}
              onChange={(value) => setSortBy(value as SortOption)}
            >
              {sortOptions
                .filter(
                  (option) =>
                    lifecycle !== 'completed' ||
                    (option.value !== 'deadline_asc' && option.value !== 'next_deadline_asc'),
                )
                .map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
            </FilterSelect>
          </IssueListControls>

          {/* Priority-Grouped Scannable Task Rows */}
          {loading ? (
            <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-xl text-center text-body-md text-on-surface-variant font-mono">
              Loading queue items…
            </div>
          ) : filteredTasks.length === 0 ? (
            <div className="flex min-h-[300px] flex-col items-center justify-center gap-xs rounded-lg border border-outline-variant bg-surface-container-lowest p-xl text-center">
              <CheckCircle2 size={28} className="text-emerald-600/70" />
              <p className="text-headline-md font-semibold text-on-surface">
                {hasActiveFilters
                  ? 'No matching issues'
                  : lifecycle === 'completed'
                    ? 'No completed issues yet'
                    : lifecycle === 'all'
                      ? 'No related issues yet'
                      : 'No active work in this view'}
              </p>
              <p className="w-full max-w-[28rem] text-body-md text-on-surface-variant">
                {hasActiveFilters
                  ? 'No tasks matched your current search and filter criteria.'
                  : lifecycle === 'completed'
                    ? 'Closed issues will appear here with their history.'
                    : 'Completed history is available in Completed. Use All to see the full history for this relationship.'}
              </p>
            </div>
          ) : (
            <div className="space-y-lg">
              {groupedTasks.map((group) => {
                const visual = groupVisuals[group.key]
                const GroupIcon = visual.icon
                return (
                  <section key={group.key} aria-label={group.label}>
                    <div className="mb-xs flex flex-wrap items-baseline justify-between gap-xs">
                      <div className="flex items-center gap-xs">
                        <GroupIcon size={17} className={visual.iconClass} />
                        <h2 className="text-body-lg font-bold text-on-surface">{group.label}</h2>
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono text-label-md font-semibold leading-none ${visual.countClass}`}
                        >
                          {group.tasks.length}
                        </span>
                      </div>
                      <span className="text-body-md text-on-surface-variant">
                        {group.description}
                      </span>
                    </div>

                    <div
                      className={`overflow-hidden rounded-lg border divide-y divide-outline-variant ${visual.containerClass}`}
                    >
                      {group.tasks.map((task) => {
                        const Priority = priorityConfig[task.priority]
                        const Status = statusConfig[task.status]
                        const PriorityIcon = Priority.icon
                        const hint = nextActionHint(task, user?.id ?? '', currentRole)
                        const isDone = task.status === 'DONE'
                        const isFailed = task.status === 'FAILED'
                        const isOverdue = !isDone && deadlineState(task, now).overdue
                        const ticketAnchor = `${currentProject?.key ?? 'TASK'}-${task.issue_number}`
                        const urgentTint =
                          group.key === 'action' && (isFailed || isOverdue)
                            ? 'bg-rose-500/[0.03]'
                            : ''

                        return (
                          <Link
                            key={task.id}
                            to={`/issues/${task.id}`}
                            state={{ queueReturn: origin }}
                            className={`group flex flex-col gap-sm px-md py-sm transition-colors sm:flex-row sm:items-center sm:justify-between ${urgentTint} ${visual.rowSurface}`}
                          >
                            <div className="flex min-w-0 flex-1 items-start gap-sm">
                              <div className="mt-0.5 shrink-0">
                                {isDone ? (
                                  <CheckCircle2 size={17} className="text-emerald-700" />
                                ) : isFailed ? (
                                  <AlertCircle size={17} className="text-rose-600" />
                                ) : (
                                  <PriorityIcon size={17} className={Priority.iconClass} />
                                )}
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-x-sm gap-y-0.5">
                                  <span
                                    className={`font-mono text-code-xs font-semibold ${
                                      isDone
                                        ? 'text-on-surface-variant line-through'
                                        : 'text-primary group-hover:underline'
                                    }`}
                                  >
                                    {ticketAnchor}
                                  </span>
                                  <h3
                                    className={`truncate text-body-md ${
                                      isDone
                                        ? 'font-normal text-on-surface-variant line-through'
                                        : 'font-semibold text-on-surface group-hover:text-primary'
                                    } transition-colors`}
                                  >
                                    {task.title}
                                  </h3>
                                </div>

                                <div className="mt-1 flex flex-wrap items-center gap-x-sm gap-y-1 text-label-md text-on-surface-variant">
                                  <span className={Priority.textClass}>{Priority.label}</span>
                                  <span>·</span>
                                  <span className="inline-flex items-center gap-1 text-on-surface-variant">
                                    <Clock size={12} />
                                    {timeAgo(task.updated_at)}
                                  </span>
                                  {task.deadline_mode !== 'none' && (
                                    <>
                                      <span>·</span>
                                      <DeadlineSummary issue={task} compact />
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center justify-between gap-xs pl-6 sm:justify-end sm:pl-0">
                              <span
                                className={`inline-flex items-center rounded-md border px-sm py-0.5 text-label-md ${actionToneClass[hint.tone]}`}
                              >
                                {hint.label}
                              </span>
                              {!isDone && (
                                <span
                                  className={`hidden items-center gap-1 rounded-full border px-sm py-0.5 text-label-md sm:inline-flex ${Status.badgeClass}`}
                                >
                                  <span className={`h-1.5 w-1.5 rounded-full ${Status.dotClass}`} />
                                  {Status.label}
                                </span>
                              )}
                              <ChevronRight
                                size={16}
                                className="text-on-surface-variant transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                              />
                            </div>
                          </Link>
                        )
                      })}
                    </div>
                  </section>
                )
              })}

              <div className="flex flex-wrap items-center justify-between gap-sm border-t border-outline-variant pt-md text-body-md text-on-surface-variant">
                <span>
                  Showing {(currentPage - 1) * pageSize + 1} to{' '}
                  {Math.min(currentPage * pageSize, filteredTasks.length)} of {filteredTasks.length}.
                </span>
                {totalPages > 1 && (
                  <div className="flex items-center gap-sm">
                    <button
                      type="button"
                      disabled={currentPage === 1}
                      onClick={() => setPage(currentPage - 1)}
                      className="rounded border border-outline-variant px-sm py-xs text-on-surface disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <span>
                      Page {currentPage} of {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={currentPage === totalPages}
                      onClick={() => setPage(currentPage + 1)}
                      className="rounded border border-outline-variant px-sm py-xs text-on-surface disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}

export default MyTasks
