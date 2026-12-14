import { CheckCircle2, X } from 'lucide-react'
import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import type { ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { PROJECT_PUBLIC_COLUMNS } from '../lib/projectColumns'
import type { Project, ProjectRole } from '../lib/database.types'
import { canReportIssues as roleCanReportIssues } from '../lib/permissions'
import { useAuth } from './AuthContext'

interface ProjectSwitchNotice {
  token: number
  key: string
  name: string
}

interface ProjectContextValue {
  projects: Project[]
  currentProject: Project | null
  currentRole: ProjectRole | null
  getProjectRole: (projectId: string) => ProjectRole | null
  canReportIssues: boolean
  loading: boolean
  error: string | null
  setCurrentProjectId: (id: string, options?: { announce?: boolean }) => void
  refreshProjects: () => Promise<void>
}

const ProjectContext = createContext<ProjectContextValue | undefined>(undefined)

const STORAGE_KEY = 'trackqa:currentProjectId'

export function ProjectProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth()
  const [projects, setProjects] = useState<Project[]>([])
  const [roles, setRoles] = useState<{ userId: string; byProject: Record<string, ProjectRole> } | null>(null)
  const [currentProjectId, setCurrentProjectIdState] = useState<string | null>(
    () => localStorage.getItem(STORAGE_KEY),
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [switchNotice, setSwitchNotice] = useState<ProjectSwitchNotice | null>(null)
  const switchNoticeTimer = useRef<number | null>(null)
  const requestVersion = useRef(0)

  useEffect(() => {
    return () => {
      if (switchNoticeTimer.current !== null) {
        window.clearTimeout(switchNoticeTimer.current)
      }
    }
  }, [])

  const refreshProjects = useCallback(async (background = false) => {
    const version = ++requestVersion.current
    if (!session) {
      setProjects([])
      setRoles(null)
      setLoading(false)
      return
    }
    if (!background) setLoading(true)
    setError(null)
    try {

      // Deliberately goes through project_members rather than a direct
      // `select * from projects` — the projects table's RLS also allows a
      // pending (not-yet-accepted) invitee to see the project row, which is
      // needed for /projects/join to show its name, but must NOT make the
      // project appear in "my projects" before they've actually accepted.
      // project_members is real membership, so joining through it is the
      // only reliable source of truth for that.
      const fetchMemberships = () =>
        supabase
          .from('project_members')
          .select(`role, project_id, project:projects(${PROJECT_PUBLIC_COLUMNS})`)
          .eq('user_id', session.user.id)

      let { data, error } = await fetchMemberships()

      if (error) {
        // Validate the session before one retry. Network failures stay visible
        // rather than signing out or being interpreted as an empty workspace.
        const { data: userData } = await supabase.auth.getUser()

        if (!userData.user) {
          throw error
        }

        // Session was actually still valid (or just got refreshed) — retry once.
        ;({ data, error } = await fetchMemberships())
      }
      if (error) throw error
      if (version !== requestVersion.current) return

      const list = (data ?? [])
        .map((row) => row.project)
        .filter((p): p is Project => !!p && !p.archived)
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())

      setProjects(list)
      setRoles({ userId: session.user.id, byProject: Object.fromEntries((data ?? []).map((row) => [row.project_id, row.role])) })

      setCurrentProjectIdState((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev
        return list[0]?.id ?? null
      })

    } catch {
      if (version === requestVersion.current) setError('Unable to load your projects. Check your connection and retry.')
    } finally {
      if (version === requestVersion.current) setLoading(false)
    }
  }, [session])

  useEffect(() => {
    refreshProjects()
  }, [refreshProjects])

  useEffect(() => {
    if (!session?.user.id) return
    const channel = supabase.channel(`project-permissions:${session.user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'project_members', filter: `user_id=eq.${session.user.id}` },
        () => { void refreshProjects(true) })
      .subscribe((status) => { if (status === 'SUBSCRIBED') void refreshProjects(true) })
    // Refresh after returning to the tab, including missed Realtime events.
    const onFocus = () => { void refreshProjects(true) }
    window.addEventListener('focus', onFocus)
    return () => {
      void supabase.removeChannel(channel)
      window.removeEventListener('focus', onFocus)
    }
  }, [session?.user.id, refreshProjects])

  const setCurrentProjectId = useCallback(
    (id: string, options?: { announce?: boolean }) => {
      try {
        localStorage.setItem(STORAGE_KEY, id)
      } catch {
        // Ignore storage errors in restricted browsing modes.
      }
      setCurrentProjectIdState(id)

      if (options?.announce) {
        const target = projects.find((p) => p.id === id)
        if (target) {
          if (switchNoticeTimer.current !== null) {
            window.clearTimeout(switchNoticeTimer.current)
          }
          setSwitchNotice({ token: Date.now(), key: target.key, name: target.name })
          switchNoticeTimer.current = window.setTimeout(() => {
            setSwitchNotice(null)
            switchNoticeTimer.current = null
          }, 3500)
        }
      }
    },
    [projects],
  )

  const getProjectRole = useCallback(
    (projectId: string): ProjectRole | null => {
      if (!session?.user.id || roles?.userId !== session.user.id) return null
      return roles.byProject[projectId] ?? null
    },
    [roles, session],
  )

  const currentProject = projects.find((p) => p.id === currentProjectId) ?? null
  const currentRole = currentProject ? getProjectRole(currentProject.id) : null

  return (
    <ProjectContext.Provider
      value={{
        projects,
        currentProject,
        currentRole,
        getProjectRole,
        canReportIssues: roleCanReportIssues(currentRole),
        loading,
        error,
        setCurrentProjectId,
        refreshProjects,
      }}
    >
      {children}
      {switchNotice && (
        <div
          key={switchNotice.token}
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 flex max-w-sm items-center gap-sm rounded-lg border border-primary/30 bg-surface-container-lowest px-md py-sm shadow-2xl animate-in fade-in-0 slide-in-from-bottom-2 duration-200"
        >
          <CheckCircle2 size={18} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
          <div className="min-w-0 flex-1">
            <p className="text-label-md font-semibold text-on-surface-variant">Switched active project</p>
            <p className="flex items-center gap-1.5 truncate text-body-md font-semibold text-on-surface">
              <span className="shrink-0 rounded bg-primary-fixed px-1.5 py-0.2 font-mono text-code-xs font-bold text-on-primary-fixed">
                [{switchNotice.key}]
              </span>
              <span className="truncate">{switchNotice.name}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (switchNoticeTimer.current !== null) {
                window.clearTimeout(switchNoticeTimer.current)
                switchNoticeTimer.current = null
              }
              setSwitchNotice(null)
            }}
            aria-label="Dismiss notification"
            className="rounded p-1 text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </ProjectContext.Provider>
  )
}

export function useProject() {
  const ctx = useContext(ProjectContext)
  if (!ctx) {
    throw new Error('useProject must be used within a ProjectProvider')
  }
  return ctx
}
