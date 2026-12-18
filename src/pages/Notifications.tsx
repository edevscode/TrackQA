import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Bot,
  CheckCheck,
  Clock,
  Layers,
  MailOpen,
  Trash2,
  UserPlus,
} from 'lucide-react'
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../components/Avatar'
import LoadError from '../components/LoadError'
import Sidebar from '../components/Sidebar'
import TopBar from '../components/TopBar'
import { useAuth } from '../contexts/AuthContext'
import { useProject } from '../contexts/ProjectContext'
import { useRealtimeSync } from '../hooks/useRealtimeSync'
import {
  fetchLiveRemindersData,
  fetchNotificationsData,
  invalidateNotificationsCache,
  prefetchProjectSettingsData,
  queryCache,
  type EnrichedNotificationItem,
} from '../lib/cache'
import type { IssuePriority } from '../lib/database.types'
import type { ActionHintTone } from '../lib/issueWork'
import {
  buildNotificationThreads,
  countUrgentLiveReminders,
  describeNotification,
  filterNotificationThreads,
  formatRelativeTime,
  type DeadlineAlertSeverity,
  type LiveRemindersBundle,
  type NotificationBadgeTone,
  type NotificationTab,
  type NotificationThread,
} from '../lib/notifications'
import { supabase } from '../lib/supabase'

export type EnrichedNotification = EnrichedNotificationItem

const badgeToneClasses: Record<NotificationBadgeTone, string> = {
  primary: 'bg-primary-fixed/50 text-primary',
  amber: 'bg-amber-500/10 text-amber-800',
  emerald: 'bg-emerald-500/10 text-emerald-700',
  rose: 'bg-rose-500/10 text-rose-700',
  neutral: 'bg-surface-container text-on-surface-variant',
}

const priorityBadgeClasses: Record<IssuePriority, string> = {
  CRITICAL: 'bg-rose-500/10 text-rose-700',
  HIGH: 'bg-amber-500/10 text-amber-800',
  MEDIUM: 'bg-surface-container text-on-surface-variant',
  LOW: 'bg-surface-container text-on-surface-variant',
}

const priorityLabels: Record<IssuePriority, string> = {
  CRITICAL: 'Critical',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
}

const actionToneClasses: Record<ActionHintTone, string> = {
  urgent: 'bg-rose-500/10 text-rose-700',
  action: 'bg-primary-fixed/50 text-primary',
  progress: 'bg-sky-500/10 text-sky-800',
  waiting: 'bg-surface-container text-on-surface-variant',
  done: 'bg-emerald-500/10 text-emerald-700',
}

const deadlineSeverityStyles: Record<
  DeadlineAlertSeverity,
  { badge: string; iconBg: string; iconColor: string }
> = {
  overdue: {
    badge: 'bg-rose-500/10 text-rose-700',
    iconBg: 'bg-rose-500/10',
    iconColor: 'text-rose-700',
  },
  missed_stage: {
    badge: 'bg-amber-500/10 text-amber-800',
    iconBg: 'bg-amber-500/10',
    iconColor: 'text-amber-800',
  },
  due_soon: {
    badge: 'bg-primary-fixed/50 text-primary',
    iconBg: 'bg-primary-fixed/40',
    iconColor: 'text-primary',
  },
}

const emptyReminders: LiveRemindersBundle = {
  deadlineAlerts: [],
  pendingFindings: [],
  pendingInvitesCount: 0,
}

function Notifications() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { currentProject, projects, getProjectRole, setCurrentProjectId } = useProject()

  const [loadError, setLoadError] = useState<string | null>(null)
  const [notifications, setNotifications] = useState<EnrichedNotification[]>([])
  const [reminders, setReminders] = useState<LiveRemindersBundle>(emptyReminders)
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<NotificationTab>('all')
  const [scopeCurrentProjectOnly, setScopeCurrentProjectOnly] = useState(false)
  const [showAllDeadlines, setShowAllDeadlines] = useState(false)
  const [activeThreadKey, setActiveThreadKey] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    thread: NotificationThread
  } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{
    removed: EnrichedNotification[]
    ids: string[]
    timeoutId: ReturnType<typeof setTimeout>
  } | null>(null)

  const hasLoadedOnceRef = useRef(false)
  const pendingDeleteRef = useRef(pendingDelete)
  useEffect(() => {
    pendingDeleteRef.current = pendingDelete
  }, [pendingDelete])

  const load = useCallback(
    async (forceRefresh = false) => {
      if (!user) return

      const cacheKey = `notifications:${user.id}`
      const hasCached = !forceRefresh && queryCache.get(cacheKey)

      if (!hasCached && !hasLoadedOnceRef.current) {
        setLoading(true)
      }

      setLoadError(null)
      try {
        const [notifData, reminderData] = await Promise.all([
          fetchNotificationsData(user.id, { forceRefresh }),
          fetchLiveRemindersData(user.id, user.email, projects, getProjectRole, {
            forceRefresh,
          }).catch(() => emptyReminders),
        ])
        setNotifications(notifData)
        setReminders(reminderData)
        hasLoadedOnceRef.current = true
      } catch {
        setLoadError('Unable to load notifications. Check your connection and retry.')
      } finally {
        setLoading(false)
      }

      if (currentProject?.id) {
        prefetchProjectSettingsData(currentProject.id)
      }
    },
    [user, projects, getProjectRole, currentProject],
  )

  useEffect(() => {
    void load()
  }, [load])

  useRealtimeSync({
    projectId: currentProject?.id,
    userId: user?.id,
    onRefresh: () => void load(true),
  })

  const markThreadAsRead = useCallback(
    async (threadNotifs: EnrichedNotification[]) => {
      const unreadIds = threadNotifs.filter((n) => !n.is_read).map((n) => n.id)
      if (unreadIds.length === 0) return
      const now = new Date().toISOString()
      setNotifications((prev) =>
        prev.map((n) =>
          unreadIds.includes(n.id) ? { ...n, is_read: true, read_at: now } : n,
        ),
      )
      if (user?.id) invalidateNotificationsCache(user.id)
      await supabase
        .from('notifications')
        .update({ is_read: true, read_at: now })
        .in('id', unreadIds)
    },
    [user],
  )

  const markThreadAsUnread = useCallback(
    async (threadNotifs: EnrichedNotification[]) => {
      const ids = threadNotifs.map((n) => n.id)
      if (ids.length === 0) return
      setNotifications((prev) =>
        prev.map((n) =>
          ids.includes(n.id) ? { ...n, is_read: false, read_at: null } : n,
        ),
      )
      if (user?.id) invalidateNotificationsCache(user.id)
      await supabase
        .from('notifications')
        .update({ is_read: false, read_at: null })
        .in('id', ids)
    },
    [user],
  )

  const markAllRead = async () => {
    const unreadIds = notifications.filter((n) => !n.is_read).map((n) => n.id)
    if (unreadIds.length === 0) return
    const now = new Date().toISOString()
    setNotifications((prev) =>
      prev.map((n) => ({ ...n, is_read: true, read_at: now })),
    )
    if (user?.id) invalidateNotificationsCache(user.id)
    await supabase
      .from('notifications')
      .update({ is_read: true, read_at: now })
      .in('id', unreadIds)
  }

  const deleteThread = (threadNotifs: EnrichedNotification[]) => {
    const idsToDelete = threadNotifs.map((n) => n.id)
    if (idsToDelete.length === 0) return

    if (pendingDeleteRef.current) {
      clearTimeout(pendingDeleteRef.current.timeoutId)
      void supabase.from('notifications').delete().in('id', pendingDeleteRef.current.ids)
    }

    const removedList = notifications.filter((n) => idsToDelete.includes(n.id))
    setNotifications((prev) => prev.filter((n) => !idsToDelete.includes(n.id)))

    if (activeThreadKey && threadNotifs.some((n) => n.id === threadNotifs[0]?.id)) {
      setActiveThreadKey(null)
    }

    const timeoutId = setTimeout(async () => {
      await supabase.from('notifications').delete().in('id', idsToDelete)
      if (user?.id) invalidateNotificationsCache(user.id)
      setPendingDelete(null)
    }, 4000)

    setPendingDelete({
      removed: removedList,
      ids: idsToDelete,
      timeoutId,
    })
  }

  const undoDelete = () => {
    if (!pendingDelete) return
    clearTimeout(pendingDelete.timeoutId)
    setNotifications((prev) => [...prev, ...pendingDelete.removed])
    setPendingDelete(null)
  }

  const openTarget = useCallback(
    (path: string, projectId: string | null) => {
      if (
        projectId &&
        currentProject?.id !== projectId &&
        projects.some((p) => p.id === projectId)
      ) {
        startTransition(() => {
          setCurrentProjectId(projectId)
        })
      }
      navigate(path)
    },
    [currentProject?.id, projects, setCurrentProjectId, navigate],
  )

  const handleDirectAction = (thread: NotificationThread) => {
    const { ctaPath } = thread.latestPresentation
    if (thread.unreadCount > 0) {
      void markThreadAsRead(thread.notifications)
    }
    if (ctaPath) {
      openTarget(ctaPath, thread.projectId)
    } else {
      setActiveThreadKey(thread.key)
    }
  }

  const handleOpenThread = (thread: NotificationThread) => {
    setActiveThreadKey(thread.key)
    if (thread.unreadCount > 0) {
      void markThreadAsRead(thread.notifications)
    }
  }

  const projectIdFilter = scopeCurrentProjectOnly && currentProject ? currentProject.id : null

  const threads = useMemo(
    () => buildNotificationThreads(notifications, user?.id, getProjectRole),
    [notifications, user?.id, getProjectRole],
  )

  const displayedThreads = useMemo(
    () => filterNotificationThreads(threads, activeTab, projectIdFilter),
    [threads, activeTab, projectIdFilter],
  )

  const scopedThreads = useMemo(
    () => filterNotificationThreads(threads, 'all', projectIdFilter),
    [threads, projectIdFilter],
  )

  const attentionCount = useMemo(
    () => scopedThreads.filter((t) => t.needsAction || t.unreadCount > 0).length,
    [scopedThreads],
  )

  const unreadThreadCount = useMemo(
    () => scopedThreads.filter((t) => t.unreadCount > 0).length,
    [scopedThreads],
  )

  const totalUnreadCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications],
  )

  const activeThread = useMemo(
    () => threads.find((t) => t.key === activeThreadKey) ?? null,
    [threads, activeThreadKey],
  )

  const visibleDeadlines = useMemo(
    () =>
      projectIdFilter
        ? reminders.deadlineAlerts.filter((item) => item.projectId === projectIdFilter)
        : reminders.deadlineAlerts,
    [reminders.deadlineAlerts, projectIdFilter],
  )

  const visibleFindings = useMemo(
    () =>
      projectIdFilter
        ? reminders.pendingFindings.filter((item) => item.projectId === projectIdFilter)
        : reminders.pendingFindings,
    [reminders.pendingFindings, projectIdFilter],
  )

  const liveReminderCount = useMemo(
    () => countUrgentLiveReminders(reminders, projectIdFilter),
    [reminders, projectIdFilter],
  )

  const displayedDeadlines = showAllDeadlines ? visibleDeadlines : visibleDeadlines.slice(0, 5)

  return (
    <div className="flex min-h-screen bg-surface">
      <Sidebar />

      <div className="flex flex-1 flex-col min-w-0">
        <TopBar />

        <main className="mx-auto w-full max-w-[1040px] flex-1 px-md py-md lg:px-lg lg:py-lg">
          <LoadError message={loadError} onRetry={() => void load(true)} />

          {activeThread ? (
            /* Full Thread History View */
            <div className="space-y-md animate-in fade-in duration-100">
              <button
                type="button"
                onClick={() => setActiveThreadKey(null)}
                className="inline-flex items-center gap-xs text-body-sm font-semibold text-on-surface-variant hover:text-primary transition-colors"
              >
                <ArrowLeft size={16} />
                <span>Back to Notifications</span>
              </button>

              {/* Thread Summary Header */}
              <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-md sm:p-lg">
                <div className="flex flex-wrap items-start justify-between gap-md">
                  <div className="min-w-0 flex-1 space-y-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      {activeThread.projectKey && (
                        <span className="rounded bg-surface-container px-2 py-0.5 font-mono text-xs font-semibold text-on-surface-variant">
                          {activeThread.projectKey}
                        </span>
                      )}
                      {activeThread.issueCode && (
                        <span className="rounded bg-primary-fixed/50 px-2 py-0.5 font-mono text-xs font-semibold text-primary">
                          {activeThread.issueCode}
                        </span>
                      )}
                      {activeThread.latestPresentation.priority && (
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${priorityBadgeClasses[activeThread.latestPresentation.priority]}`}
                        >
                          {priorityLabels[activeThread.latestPresentation.priority]}
                        </span>
                      )}
                      {activeThread.latestPresentation.issueStatusLabel && (
                        <span className="rounded-full bg-surface-container px-2.5 py-0.5 text-xs font-medium text-on-surface-variant">
                          {activeThread.latestPresentation.issueStatusLabel}
                        </span>
                      )}
                    </div>

                    <h1 className="text-headline-md font-bold text-on-surface break-words">
                      {activeThread.sourceTitle}
                    </h1>
                    <p className="text-body-sm text-on-surface-variant">
                      {activeThread.projectName ? `${activeThread.projectName} · ` : ''}
                      {activeThread.notifications.length}{' '}
                      {activeThread.notifications.length === 1 ? 'update' : 'updates'}
                    </p>
                  </div>

                  {activeThread.latestPresentation.ctaPath &&
                    activeThread.latestPresentation.ctaLabel && (
                      <button
                        type="button"
                        onClick={() =>
                          openTarget(
                            activeThread.latestPresentation.ctaPath!,
                            activeThread.projectId,
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-md py-sm text-body-sm font-semibold text-on-primary hover:bg-primary-container transition-colors"
                      >
                        <span>{activeThread.latestPresentation.ctaLabel}</span>
                        <ArrowRight size={15} />
                      </button>
                    )}
                </div>
              </div>

              {/* Chronological Updates */}
              <div className="rounded-xl border border-outline-variant bg-surface-container-lowest divide-y divide-outline-variant">
                {activeThread.notifications
                  .slice()
                  .sort(
                    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
                  )
                  .map((notif) => {
                    const role = notif.project_id ? getProjectRole(notif.project_id) : null
                    const view = describeNotification(notif, user?.id, role)

                    return (
                      <div key={notif.id} className="flex gap-md p-md sm:p-lg">
                        <Avatar
                          name={notif.actor?.full_name}
                          avatarUrl={notif.actor?.avatar_url}
                          size={36}
                          className="shrink-0"
                        />
                        <div className="min-w-0 flex-1 space-y-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-body-md font-semibold text-on-surface">
                              {view.actorName}
                            </span>
                            <span className="text-body-md text-on-surface-variant">
                              {view.headline}
                            </span>
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${badgeToneClasses[view.badgeTone]}`}
                            >
                              {view.badgeLabel}
                            </span>
                            <span className="text-xs text-on-surface-variant">
                              · {formatRelativeTime(notif.created_at)}
                            </span>
                          </div>

                          {view.contextExcerpt && (
                            <div className="mt-xs rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 text-body-sm text-on-surface">
                              {view.contextLabel && (
                                <span className="mr-1.5 font-semibold text-on-surface-variant">
                                  {view.contextLabel}:
                                </span>
                              )}
                              <span className="whitespace-pre-wrap break-words">
                                {view.contextExcerpt}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
              </div>
            </div>
          ) : (
            /* Main Notification & Alert Center */
            <div className="space-y-lg">
              {/* Page Header */}
              <div className="flex flex-col gap-sm sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="text-headline-xl font-bold tracking-tight text-on-surface">
                      Notifications
                    </h1>
                    {totalUnreadCount > 0 && (
                      <span className="inline-flex items-center rounded-full bg-primary-fixed/60 px-2.5 py-0.5 text-xs font-semibold text-primary">
                        {totalUnreadCount} unread
                      </span>
                    )}
                  </div>
                  <p className="mt-xs text-body-sm text-on-surface-variant">
                    Deadline reminders, pending reviews, QA outcomes, and team updates.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-xs sm:gap-sm">
                  {projects.length > 1 && currentProject && (
                    <button
                      type="button"
                      onClick={() => setScopeCurrentProjectOnly((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-sm py-xs text-xs font-semibold transition-colors ${
                        scopeCurrentProjectOnly
                          ? 'border-primary bg-primary-fixed/40 text-primary'
                          : 'border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container'
                      }`}
                    >
                      <Layers size={14} />
                      <span>
                        {scopeCurrentProjectOnly ? `[${currentProject.key}] only` : 'All projects'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void markAllRead()}
                    disabled={totalUnreadCount === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant bg-surface-container-lowest px-sm py-xs text-xs font-semibold text-on-surface hover:bg-surface-container transition-colors disabled:opacity-50"
                  >
                    <CheckCheck size={14} />
                    <span>Mark all read</span>
                  </button>
                </div>
              </div>

              {/* Section 1: Live Alerts & Reminders */}
              {!loading && liveReminderCount > 0 && (
                <section aria-label="Alerts and reminders" className="space-y-sm">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-title-md font-semibold text-on-surface">
                      Alerts &amp; Reminders
                    </h2>
                    <span className="inline-flex items-center rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                      {liveReminderCount} {liveReminderCount === 1 ? 'reminder' : 'reminders'}
                    </span>
                  </div>

                  <div className="rounded-xl border border-outline-variant bg-surface-container-lowest divide-y divide-outline-variant overflow-hidden">
                    {/* Pending Invitations */}
                    {reminders.pendingInvitesCount > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-md p-md">
                        <div className="flex min-w-0 flex-1 items-start gap-sm">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-fixed/50 text-primary">
                            <UserPlus size={18} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-full bg-primary-fixed/50 px-2.5 py-0.5 text-xs font-semibold text-primary">
                                Team Invitation
                              </span>
                            </div>
                            <p className="mt-1 text-body-md font-semibold text-on-surface">
                              You have {reminders.pendingInvitesCount} pending project{' '}
                              {reminders.pendingInvitesCount === 1 ? 'invitation' : 'invitations'}
                            </p>
                            <p className="text-body-sm text-on-surface-variant">
                              Review and accept or decline access to join the project workspace.
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => navigate('/projects/join')}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-sm py-xs text-xs font-semibold text-on-primary hover:bg-primary-container transition-colors"
                        >
                          <span>Review invitations</span>
                          <ArrowRight size={14} />
                        </button>
                      </div>
                    )}

                    {/* Pending AI Findings */}
                    {visibleFindings.map((findingAlert) => (
                      <div
                        key={`ai:${findingAlert.projectId}`}
                        className="flex flex-wrap items-center justify-between gap-md p-md"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-sm">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-fixed/40 text-primary">
                            <Bot size={18} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-full bg-primary-fixed/50 px-2.5 py-0.5 text-xs font-semibold text-primary">
                                AI Review Needed
                              </span>
                              <span className="rounded bg-surface-container px-2 py-0.5 font-mono text-xs font-semibold text-on-surface-variant">
                                {findingAlert.projectKey}
                              </span>
                              {findingAlert.latestCreatedAt && (
                                <span className="text-xs text-on-surface-variant">
                                  · {formatRelativeTime(findingAlert.latestCreatedAt)}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-body-md font-semibold text-on-surface">
                              {findingAlert.count}{' '}
                              {findingAlert.count === 1 ? 'AI finding' : 'AI findings'} waiting for
                              human confirmation in {findingAlert.projectName}
                            </p>
                            {findingAlert.latestTitle && (
                              <p className="truncate text-body-sm text-on-surface-variant">
                                Latest: “{findingAlert.latestTitle}”
                              </p>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => openTarget('/ai-findings', findingAlert.projectId)}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-outline-variant bg-surface px-sm py-xs text-xs font-semibold text-on-surface hover:bg-surface-container transition-colors"
                        >
                          <span>Review findings</span>
                          <ArrowRight size={14} />
                        </button>
                      </div>
                    ))}

                    {/* Deadline Alerts */}
                    {displayedDeadlines.map((alert) => {
                      const styles = deadlineSeverityStyles[alert.severity]
                      return (
                        <div
                          key={alert.id}
                          className="flex flex-wrap items-center justify-between gap-md p-md"
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-sm">
                            <div
                              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${styles.iconBg} ${styles.iconColor}`}
                            >
                              {alert.severity === 'due_soon' ? (
                                <Clock size={18} />
                              ) : (
                                <AlertTriangle size={18} />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${styles.badge}`}
                                >
                                  {alert.severityLabel}
                                </span>
                                <span className="rounded bg-surface-container px-2 py-0.5 font-mono text-xs font-semibold text-on-surface-variant">
                                  {alert.issueCode}
                                </span>
                                <span
                                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${actionToneClasses[alert.actionHint.tone]}`}
                                >
                                  {alert.actionHint.label}
                                </span>
                              </div>
                              <p className="mt-1 truncate text-body-md font-semibold text-on-surface">
                                {alert.title}
                              </p>
                              <p className="text-body-sm text-on-surface-variant">
                                {alert.detail}
                                {' · '}
                                {alert.statusLabel}
                                {alert.projectName && !scopeCurrentProjectOnly
                                  ? ` · ${alert.projectName}`
                                  : ''}
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => openTarget(alert.ctaPath, alert.projectId)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-outline-variant bg-surface px-sm py-xs text-xs font-semibold text-on-surface hover:bg-surface-container transition-colors"
                          >
                            <span>{alert.ctaLabel}</span>
                            <ArrowRight size={14} />
                          </button>
                        </div>
                      )
                    })}

                    {visibleDeadlines.length > 5 && (
                      <div className="bg-surface-container-low px-md py-xs text-center">
                        <button
                          type="button"
                          onClick={() => setShowAllDeadlines((v) => !v)}
                          className="text-xs font-semibold text-primary hover:underline"
                        >
                          {showAllDeadlines
                            ? 'Show fewer deadline reminders'
                            : `Show all ${visibleDeadlines.length} deadline reminders`}
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* Section 2: Activity Updates */}
              <section aria-label="Activity notifications" className="space-y-sm">
                <div className="flex flex-wrap items-center justify-between gap-sm">
                  <h2 className="text-title-md font-semibold text-on-surface">
                    Recent Activity
                  </h2>

                  <div
                    role="tablist"
                    aria-label="Notification filters"
                    className="inline-flex items-center gap-1 rounded-lg border border-outline-variant bg-surface-container-lowest p-1"
                  >
                    {(
                      [
                        { id: 'all', label: 'All', count: scopedThreads.length },
                        { id: 'attention', label: 'Needs Attention', count: attentionCount },
                        { id: 'unread', label: 'Unread', count: unreadThreadCount },
                      ] as const
                    ).map((tab) => {
                      const active = activeTab === tab.id
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setActiveTab(tab.id)}
                          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                            active
                              ? 'bg-primary text-on-primary shadow-xs'
                              : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
                          }`}
                        >
                          <span>{tab.label}</span>
                          <span
                            className={`rounded-full px-1.5 py-0.2 text-xs ${
                              active
                                ? 'bg-white/20 text-on-primary'
                                : 'bg-surface-container text-on-surface-variant'
                            }`}
                          >
                            {tab.count}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Activity Feed Card */}
                <div className="rounded-xl border border-outline-variant bg-surface-container-lowest overflow-hidden">
                  {loading ? (
                    <div className="p-xl text-center text-body-md text-on-surface-variant">
                      Loading notifications…
                    </div>
                  ) : displayedThreads.length === 0 ? (
                    <div className="flex min-h-[260px] flex-col items-center justify-center p-xl text-center">
                      <div className="mb-sm flex h-11 w-11 items-center justify-center rounded-full bg-surface-container text-on-surface-variant">
                        <Bell size={20} />
                      </div>
                      <p className="text-title-md font-semibold text-on-surface">
                        {activeTab === 'unread'
                          ? 'All caught up'
                          : activeTab === 'attention'
                            ? 'Nothing needs your immediate attention'
                            : 'No notifications yet'}
                      </p>
                      <p className="mt-xs w-full max-w-[28rem] text-body-sm text-on-surface-variant">
                        {activeTab !== 'all'
                          ? 'Switch back to All to review earlier updates and QA activity.'
                          : 'Assignments, QA verification results, comments, and invitations will appear here with full context.'}
                      </p>
                      {activeTab !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('all')}
                          className="mt-sm text-body-sm font-semibold text-primary hover:underline"
                        >
                          Show all activity
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="divide-y divide-outline-variant">
                      {displayedThreads.map((thread) => {
                        const latest = thread.latestNotification
                        const view = thread.latestPresentation
                        const hasUnread = thread.unreadCount > 0

                        return (
                          <div
                            key={thread.key}
                            onContextMenu={(e) => {
                              e.preventDefault()
                              setContextMenu({ x: e.clientX, y: e.clientY, thread })
                            }}
                            className={`flex items-start gap-md p-md sm:p-lg transition-colors hover:bg-surface-container-low/60 ${
                              hasUnread ? 'bg-primary-fixed/10' : 'bg-surface-container-lowest'
                            }`}
                          >
                            <div className="relative shrink-0">
                              <Avatar
                                name={latest.actor?.full_name}
                                avatarUrl={latest.actor?.avatar_url}
                                size={36}
                              />
                              {hasUnread && (
                                <span
                                  aria-label="Unread"
                                  className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-surface-container-lowest"
                                />
                              )}
                            </div>

                            <div className="min-w-0 flex-1 space-y-xs">
                              {/* Line 1: Actor + What Happened + Event Badge + Timestamp */}
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                                  <span className="text-body-md font-semibold text-on-surface">
                                    {view.actorName}
                                  </span>
                                  <span className="text-body-md text-on-surface-variant">
                                    {view.headline}
                                  </span>
                                  <span
                                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${badgeToneClasses[view.badgeTone]}`}
                                  >
                                    {view.badgeLabel}
                                  </span>
                                </div>

                                <div className="flex shrink-0 items-center gap-2 text-xs text-on-surface-variant">
                                  <span>{formatRelativeTime(latest.created_at)}</span>
                                  {thread.unreadCount > 1 && (
                                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-bold text-on-primary">
                                      {thread.unreadCount}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {/* Line 2: Ticket / Project Reference + Priority + Live Status + Next Action */}
                              <div className="flex flex-wrap items-center gap-2">
                                {view.issueCode && (
                                  <span className="rounded bg-surface-container px-2 py-0.5 font-mono text-xs font-semibold text-on-surface">
                                    {view.issueCode}
                                  </span>
                                )}
                                <span className="min-w-0 truncate text-body-md font-medium text-on-surface">
                                  {thread.sourceTitle}
                                </span>
                                {view.priority && (
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${priorityBadgeClasses[view.priority]}`}
                                  >
                                    {priorityLabels[view.priority]}
                                  </span>
                                )}
                                {view.issueStatusLabel && (
                                  <span className="rounded-full bg-surface-container px-2 py-0.5 text-xs font-medium text-on-surface-variant">
                                    {view.issueStatusLabel}
                                  </span>
                                )}
                                {view.actionHint &&
                                  (view.actionHint.tone === 'urgent' ||
                                    view.actionHint.tone === 'action') && (
                                    <span
                                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${actionToneClasses[view.actionHint.tone]}`}
                                    >
                                      {view.actionHint.label}
                                    </span>
                                  )}
                                {view.projectName && !scopeCurrentProjectOnly && !view.issueCode && (
                                  <span className="text-xs text-on-surface-variant">
                                    · {view.projectName}
                                  </span>
                                )}
                              </div>

                              {/* Line 3: Actual Context Excerpt (QA Failure Reason / Note / Comment) */}
                              {view.contextExcerpt && (
                                <div className="mt-xs rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 text-body-sm text-on-surface">
                                  {view.contextLabel && (
                                    <span className="mr-1.5 font-semibold text-on-surface-variant">
                                      {view.contextLabel}:
                                    </span>
                                  )}
                                  <span className="break-words">{view.contextExcerpt}</span>
                                </div>
                              )}

                              {/* Line 4: 1-Click Action Row */}
                              <div className="flex flex-wrap items-center justify-between gap-2 pt-xs">
                                <div className="flex flex-wrap items-center gap-2">
                                  {view.ctaPath && view.ctaLabel && (
                                    <button
                                      type="button"
                                      onClick={() => handleDirectAction(thread)}
                                      className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1 text-xs font-semibold text-on-primary hover:bg-primary-container transition-colors"
                                    >
                                      <span>{view.ctaLabel}</span>
                                      <ArrowRight size={13} />
                                    </button>
                                  )}

                                  {thread.notifications.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenThread(thread)}
                                      className="rounded-md border border-outline-variant bg-surface px-2.5 py-1 text-xs font-semibold text-on-surface-variant hover:bg-surface-container hover:text-on-surface transition-colors"
                                    >
                                      View {thread.notifications.length} updates
                                    </button>
                                  )}
                                </div>

                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      hasUnread
                                        ? void markThreadAsRead(thread.notifications)
                                        : void markThreadAsUnread(thread.notifications)
                                    }
                                    title={hasUnread ? 'Mark as read' : 'Mark as unread'}
                                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-on-surface-variant hover:bg-surface-container hover:text-on-surface transition-colors"
                                  >
                                    <MailOpen size={13} />
                                    <span>{hasUnread ? 'Mark read' : 'Mark unread'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => deleteThread(thread.notifications)}
                                    title="Remove notification"
                                    aria-label="Remove notification"
                                    className="inline-flex items-center rounded-md p-1.5 text-on-surface-variant hover:bg-rose-500/10 hover:text-error transition-colors"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}
        </main>
      </div>

      {contextMenu && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setContextMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault()
              setContextMenu(null)
            }}
          />
          <div
            className="fixed z-50 w-44 rounded-lg border border-outline-variant bg-surface-container-lowest py-xs shadow-md"
            style={{ top: contextMenu.y, left: contextMenu.x }}
          >
            <button
              type="button"
              onClick={() => {
                if (contextMenu.thread.unreadCount > 0) {
                  void markThreadAsRead(contextMenu.thread.notifications)
                } else {
                  void markThreadAsUnread(contextMenu.thread.notifications)
                }
                setContextMenu(null)
              }}
              className="block w-full px-sm py-xs text-left text-body-sm text-on-surface hover:bg-surface-container transition-colors"
            >
              {contextMenu.thread.unreadCount > 0 ? 'Mark as read' : 'Mark as unread'}
            </button>
            <button
              type="button"
              onClick={() => {
                deleteThread(contextMenu.thread.notifications)
                setContextMenu(null)
              }}
              className="block w-full px-sm py-xs text-left text-body-sm text-error hover:bg-rose-500/10 transition-colors"
            >
              Remove notification
            </button>
          </div>
        </>
      )}

      {pendingDelete && (
        <div
          role="status"
          className="fixed bottom-lg left-1/2 z-50 flex -translate-x-1/2 items-center gap-sm rounded-lg border border-outline-variant bg-surface-container-lowest px-md py-sm shadow-lg"
        >
          <span className="text-body-sm text-on-surface">Notification removed</span>
          <button
            type="button"
            onClick={undoDelete}
            className="text-body-sm font-semibold text-primary hover:underline"
          >
            Undo
          </button>
        </div>
      )}
    </div>
  )
}

export default Notifications
