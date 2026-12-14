import { issueStatusLabels, issueStatusLabel } from '../lib/issueWork'
import DeadlineFields from '../components/DeadlineFields'
import { useLocalDeadlineInput } from '../hooks/useLocalDeadlineInput'
import DeadlineSummary from '../components/DeadlineSummary'
import { canDevelopIssues } from '../lib/permissions'
import DeadlineHistoryPanel from '../components/DeadlineHistoryPanel'
import { deadlineInput, deadlinePayload, validateDeadlines, emptyDeadlines, removedDeadlineTargets, deadlineLabel, deadlineMode, formatSavedDeadline } from '../lib/deadlines'
import type { DeadlineHistory } from '../lib/database.types'
import { uploadFiles } from '../lib/uploadBatch'
import LoadError from '../components/LoadError'
import { queueReturn } from '../lib/issueQueue'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { saveIssueAttachment, resolveAttachmentUrls, removeAttachmentFile } from '../lib/attachments'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUp,
  ChevronUp,
  CircleCheck,
  Clock,
  Code2,
  Equal,
  FileText,
  FlaskConical,
  MessageSquare,
  Paperclip,
  Pencil,
  RotateCcw,
  Trash2,
  UploadCloud,
  X,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent, ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import Avatar from '../components/Avatar'
import ConfirmModal from '../components/ConfirmModal'
import ImagePreviewModal, { type PreviewImage } from '../components/ImagePreviewModal'
import Sidebar from '../components/Sidebar'
import TopBar from '../components/TopBar'
import { useAuth } from '../contexts/AuthContext'
import { useProject } from '../contexts/ProjectContext'
import { useRealtimeSync } from '../hooks/useRealtimeSync'
import { invalidateProjectCache } from '../lib/cache'
import { MAX_UPLOAD_BYTES } from '../lib/cloudinary'
import { supabase } from '../lib/supabase'
import { PROJECT_PUBLIC_COLUMNS } from '../lib/projectColumns'
import type {
  ActivityAction,
  Issue,
  IssueAttachment,
  IssuePriority,
  IssueStatus,
  Project,
  ProjectRole,
  QaVerification,
  QaVerificationAttachment,
} from '../lib/database.types'

const workflowSteps: { status: IssueStatus; label: string; stepNumber: string }[] = [
  { status: 'OPEN', label: issueStatusLabels.OPEN, stepNumber: '01' },
  { status: 'IN_PROGRESS', label: issueStatusLabels.IN_PROGRESS, stepNumber: '02' },
  { status: 'FOR_TESTING', label: issueStatusLabels.FOR_TESTING, stepNumber: '03' },
  { status: 'PASSED', label: issueStatusLabels.PASSED, stepNumber: '04' },
  { status: 'DONE', label: issueStatusLabels.DONE, stepNumber: '05' },
]

const priorityConfig: Record<
  IssuePriority,
  { label: string; icon: typeof ChevronsUp; badgeClass: string; iconClass: string }
> = {
  CRITICAL: {
    label: 'Critical',
    icon: ChevronsUp,
    badgeClass: 'border-rose-600/30 bg-rose-500/10 text-rose-900',
    iconClass: 'text-rose-600',
  },
  HIGH: {
    label: 'High',
    icon: ChevronUp,
    badgeClass: 'border-amber-600/30 bg-amber-500/10 text-amber-900',
    iconClass: 'text-amber-700',
  },
  MEDIUM: {
    label: 'Medium',
    icon: Equal,
    badgeClass: 'border-outline-variant bg-surface-container-low text-on-surface-variant',
    iconClass: 'text-on-surface-variant',
  },
  LOW: {
    label: 'Low',
    icon: ChevronDown,
    badgeClass: 'border-outline-variant bg-surface-container-low text-on-surface-variant',
    iconClass: 'text-on-surface-variant',
  },
}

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

const activityText: Partial<Record<ActivityAction, (a: TimelineActivity) => string>> = {
  CREATED: () => 'created this issue',
  ASSIGNED: () => 'assigned this issue',
  REASSIGNED: () => 'reassigned this issue',
  PRIORITY_CHANGED: (a) => `changed priority from ${a.from_value} to ${a.to_value}`,
  STATUS_CHANGED: (a) => `changed status to ${issueStatusLabel(a.to_value)}`,
  SUBMITTED_FOR_TESTING: () => 'submitted this issue for QA verification',
  QA_PASSED: () => 'marked QA as PASSED',
  QA_FAILED: () => 'marked QA as FAILED',
  MARKED_DONE: () => 'closed this issue as DONE',
}

type Member = {
  user_id: string
  full_name: string | null
  avatar_url?: string | null
  role: ProjectRole
}

type TimelineActivity = {
  id: string
  action: ActivityAction
  from_value: string | null
  to_value: string | null
  created_at: string
  actor: { full_name: string | null } | null
}

type TimelineComment = {
  id: string
  content: string
  created_at: string
  author: { full_name: string | null; avatar_url: string | null } | null
}

type AttachmentRow = IssueAttachment & {
  url: string
  uploader: { full_name: string | null } | null
}

function isImageAttachment(mimeType: string | null, fileName?: string | null) {
  if (mimeType && mimeType.startsWith('image/')) return true
  if (fileName) {
    return /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(fileName)
  }
  return false
}

function formatBytes(bytes: number | null) {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function IssueDetail() {
  const { issueId } = useParams<{ issueId: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const [editDeadlines, setEditDeadlines] = useLocalDeadlineInput(emptyDeadlines)
  const [reviewedRemovalKey, setReviewedRemovalKey] = useState<string | null>(null)
  const [deadlineHistory, setDeadlineHistory] = useState<DeadlineHistory[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pendingEvidence, setPendingEvidence] = useState<{ files: File[]; verificationId?: string }[]>(() => {
    const files = (location.state as { failedAttachments?: File[] } | null)?.failedAttachments
    return files?.length ? [{ files }] : []
  })
  useEffect(() => {
    // Release one-time File references without erasing the queue's return context.
    if (location.state && Object.hasOwn(location.state, 'failedAttachments')) {
      const origin = (location.state as { queueReturn?: unknown }).queueReturn
      navigate({ pathname: location.pathname, search: location.search, hash: location.hash },
        { replace: true, state: origin ? { queueReturn: origin } : null })
    }
  }, [location.pathname, location.search, location.hash, location.state, navigate])
  const { user, profile } = useAuth()
  const { currentProject, setCurrentProjectId } = useProject()

  const [issue, setIssue] = useState<Issue | null>(null)
  const returnQueue = queueReturn(location.state, issue?.project_id ?? currentProject?.id)
  const removedTargets = issue ? removedDeadlineTargets(issue, editDeadlines) : []
  const removalReviewKey = JSON.stringify([issue?.updated_at, editDeadlines.deadline_mode, removedTargets])
  const [project, setProject] = useState<Project | null>(null)
  const [reporter, setReporter] = useState<{
    full_name: string | null
    avatar_url: string | null
  } | null>(null)
  const [latestFailure, setLatestFailure] = useState<QaVerification | null>(null)
  const [latestFailureAttachments, setLatestFailureAttachments] = useState<
    (QaVerificationAttachment & { url: string })[]
  >([])
  const [members, setMembers] = useState<Member[]>([])
  const [comments, setComments] = useState<TimelineComment[]>([])
  const [activity, setActivity] = useState<TimelineActivity[]>([])
  const [attachments, setAttachments] = useState<AttachmentRow[]>([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [previewImage, setPreviewImage] = useState<PreviewImage | null>(null)

  const [comment, setComment] = useState('')
  const [postingComment, setPostingComment] = useState(false)
  const [verification, setVerification] = useState('')
  const [verifying, setVerifying] = useState(false)
  const verificationFileInputRef = useRef<HTMLInputElement>(null)
  const [verificationFiles, setVerificationFiles] = useState<File[]>([])
  const [verificationFileError, setVerificationFileError] = useState<string | null>(null)
  const [transitioning, setTransitioning] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const attachmentInputRef = useRef<HTMLInputElement>(null)
  const [uploadingAttachment, setUploadingAttachment] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const [editModalOpen, setEditModalOpen] = useState(false)
  const editDialogRef = useDialogFocus(editModalOpen, () => {
    if (!savingEdit) setEditModalOpen(false)
  })
  const [editTitle, setEditTitle] = useState('')
  const [editPriority, setEditPriority] = useState<IssuePriority>('MEDIUM')
  const [editAssigneeId, setEditAssigneeId] = useState<string>('')
  const [editDescription, setEditDescription] = useState('')
  const [editExpectedResult, setEditExpectedResult] = useState('')
  const [editActualResult, setEditActualResult] = useState('')
  const [editStepsToReproduce, setEditStepsToReproduce] = useState('')
  const [editDevice, setEditDevice] = useState('')
  const [editBrowser, setEditBrowser] = useState('')
  const [editAppVersion, setEditAppVersion] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  const [confirmModal, setConfirmModal] = useState<{
    open: boolean
    title: string
    description: ReactNode
    confirmLabel: string
    variant: 'danger' | 'warning' | 'primary'
    icon?: ReactNode
    isLoading?: boolean
    onConfirm: () => void | Promise<void>
  }>({
    open: false,
    title: '',
    description: '',
    confirmLabel: 'Confirm',
    variant: 'danger',
    onConfirm: () => {},
  })

  const load = useCallback(async () => {
    if (!issueId) return
    setLoading(true)
    setLoadError(null)
    setNotFound(false)
    try {
      const { data: issueData, error: issueError } = await supabase
        .from('v_issue_deadlines')
        .select(`*, project:projects(${PROJECT_PUBLIC_COLUMNS}), reporter:profiles!issues_reporter_id_fkey(full_name, avatar_url)`)
        .eq('id', issueId)
        .single()

      if (issueError && issueError.code !== 'PGRST116') throw issueError
      if (!issueData) {
        setNotFound(true)
        setLoading(false)
        return
      }

      const { reporter: reporterProfile, project: projectData, ...issueRow } =
        issueData as unknown as Issue & {
          project: Project | null
          reporter: { full_name: string | null; avatar_url: string | null } | null
        }

      setIssue(issueRow)
      setProject(projectData)
      setReporter(reporterProfile)

      if (mountedRef.current && projectData && localStorage.getItem('trackqa:currentProjectId') !== projectData.id) {
        setCurrentProjectId(projectData.id)
      }

      const [commentsRes, activityRes, attachmentsRes, historyRes, membersRes] = await Promise.all([
        supabase
          .from('issue_comments')
          .select(
            'id, content, created_at, author:profiles!issue_comments_author_id_fkey(full_name, avatar_url)',
          )
          .eq('issue_id', issueId)
          .order('created_at', { ascending: true }),
        supabase
          .from('issue_activity')
          .select('id, action, from_value, to_value, created_at, actor:profiles!issue_activity_actor_id_fkey(full_name)')
          .eq('issue_id', issueId)
          .neq('action', 'COMMENT_ADDED')
          .order('created_at', { ascending: true }),
        supabase
          .from('issue_attachments')
          .select('*, uploader:profiles!issue_attachments_uploaded_by_fkey(full_name)')
          .eq('issue_id', issueId)
          .order('created_at', { ascending: false }),
        supabase.from('issue_deadline_history').select('*').eq('issue_id', issueId).order('created_at', { ascending: false }).limit(100),
        supabase.from('project_members').select('user_id, role, profiles(full_name, avatar_url)').eq('project_id', issueRow.project_id),
      ])
      for (const response of [commentsRes, activityRes, attachmentsRes, historyRes, membersRes]) {
        if (response.error) throw response.error
      }
      setMembers((membersRes.data ?? []).map((member) => ({
        user_id: member.user_id, role: member.role,
        full_name: member.profiles?.full_name ?? null,
        avatar_url: member.profiles?.avatar_url ?? null,
      })))
      setDeadlineHistory(historyRes.data ?? [])
      setComments((commentsRes.data as unknown as TimelineComment[]) ?? [])
      setActivity((activityRes.data as unknown as TimelineActivity[]) ?? [])
      setAttachments(await resolveAttachmentUrls((attachmentsRes.data as unknown as AttachmentRow[]) ?? []))

      if (issueRow.status === 'FAILED') {
        const { data: failureData, error: failureError } = await supabase
          .from('qa_verifications')
          .select('*')
          .eq('issue_id', issueId)
          .eq('result', 'FAILED')
          .order('verified_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (failureError) throw failureError
        setLatestFailure(failureData)

        if (failureData) {
          const { data: evidenceData, error: evidenceError } = await supabase
            .from('qa_verification_attachments')
            .select('*')
            .eq('qa_verification_id', failureData.id)
            .order('created_at', { ascending: true })
          if (evidenceError) throw evidenceError
          setLatestFailureAttachments(await resolveAttachmentUrls(evidenceData ?? []))
        } else {
          setLatestFailureAttachments([])
        }
      } else {
        setLatestFailure(null)
        setLatestFailureAttachments([])
      }

    } catch {
      setLoadError('Unable to load this issue or its evidence. Check your connection and retry.')
    } finally {
      setLoading(false)
    }
  }, [issueId, setCurrentProjectId])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    const timer = setInterval(() => void load(), 240_000)
    return () => clearInterval(timer)
  }, [load])

  useRealtimeSync({
    projectId: issue?.project_id || project?.id || currentProject?.id,
    userId: user?.id,
    issueId: issueId,
    onRefresh: () => load(),
  })

  const updateStatus = async (status: IssueStatus) => {
    if (!issue) return
    setTransitioning(true)
    setActionError(null)
    const { error } = await supabase.from('issues').update({ status }).eq('id', issue.id)
    setTransitioning(false)
    if (error) {
      setActionError(error.message)
      return
    }
    invalidateProjectCache(issue.project_id)
    load()
  }

  const addVerificationFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return
    const incoming = Array.from(fileList)
    const oversized = incoming.some((f) => f.size > MAX_UPLOAD_BYTES)
    setVerificationFileError(
      oversized ? 'Some files exceed the 50MB limit and were skipped.' : null,
    )
    setVerificationFiles((prev) => [...prev, ...incoming.filter((f) => f.size <= MAX_UPLOAD_BYTES)])
  }

  const handleVerificationFilesSelected = (e: ChangeEvent<HTMLInputElement>) => {
    addVerificationFiles(e.target.files)
    e.target.value = ''
  }

  const removeVerificationFile = (index: number) => {
    setVerificationFiles((prev) => prev.filter((_, i) => i !== index))
  }

  const handleQaVerify = async (result: 'PASSED' | 'FAILED') => {
    if (!issue || !user) return
    setVerifying(true)
    setActionError(null)
    const { data: verificationId, error } = await supabase.rpc('qa_verify_issue', {
      p_issue_id: issue.id,
      p_result: result,
      p_comment: result === 'PASSED' ? verification || null : null,
      p_failure_reason: result === 'FAILED' ? verification || null : null,
    })
    if (error || !verificationId) {
      setVerifying(false)
      setActionError(error?.message ?? 'Failed to record verification')
      return
    }

    const failedFiles = await uploadFiles(verificationFiles, (file) =>
      saveIssueAttachment(file, issue.project_id, issue.id, user.id, verificationId))
    if (failedFiles.length) {
      setPendingEvidence((previous) => [...previous, { files: failedFiles, verificationId }])
    }
    setVerifying(false)
    setVerification('')
    setVerificationFiles([])
    invalidateProjectCache(issue.project_id)
    void load()
  }

  const retryEvidence = async () => {
    if (!pendingEvidence.length || !issue || !user) return
    setUploadingAttachment(true)
    const failedBatches: typeof pendingEvidence = []
    for (const batch of pendingEvidence) {
      const files = await uploadFiles(batch.files, (file) =>
        saveIssueAttachment(file, issue.project_id, issue.id, user.id, batch.verificationId))
      if (files.length) failedBatches.push({ ...batch, files })
    }
    // Preserve any later verification's failed uploads queued during this retry.
    setPendingEvidence((previous) => [...failedBatches, ...previous.slice(pendingEvidence.length)])
    setUploadingAttachment(false)
    void load()
  }

  const handlePostComment = async (e: FormEvent) => {
    e.preventDefault()
    if (!issue || !user || !comment.trim()) return
    setPostingComment(true)
    const { error } = await supabase.from('issue_comments').insert({
      issue_id: issue.id,
      author_id: user.id,
      content: comment.trim(),
    })
    setPostingComment(false)
    if (!error) {
      setComment('')
      load()
    }
  }

  const openEditModal = () => {
    if (!issue) return
    setEditDeadlines(deadlineInput(issue))
    setReviewedRemovalKey(null)
    setEditTitle(issue.title)
    setEditPriority(issue.priority)
    setEditAssigneeId(issue.assignee_id ?? '')
    setEditDescription(issue.description ?? '')
    setEditExpectedResult(issue.expected_result ?? '')
    setEditActualResult(issue.actual_result ?? '')
    setEditStepsToReproduce(issue.steps_to_reproduce ?? '')
    setEditDevice(issue.environment_device ?? '')
    setEditBrowser(issue.environment_browser ?? '')
    setEditAppVersion(issue.environment_app_version ?? '')
    setEditError(null)
    setEditModalOpen(true)
  }

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault()
    if (!issue || !editTitle.trim()) return
    if (editAssigneeId && editAssigneeId !== issue.assignee_id && !members.some((member) => member.user_id === editAssigneeId && canDevelopIssues(member.role))) {
      setEditError('Choose a developer or owner from this project, or leave the issue unassigned.'); return
    }
    const deadlineError = validateDeadlines(editDeadlines, editDeadlines.entry_timezone, issue)
    if (deadlineError) { setEditError(deadlineError); return }
    if (removedTargets.length && reviewedRemovalKey !== removalReviewKey) {
      setEditError('Review and confirm the saved targets that this mode change removes.'); return
    }
    setSavingEdit(true)
    setEditError(null)

    const { error } = await supabase
      .from('issues')
      .update({
        ...deadlinePayload(editDeadlines, issue),
        title: editTitle.trim(),
        priority: editPriority,
        assignee_id: editAssigneeId || null,
        description: editDescription.trim() || null,
        expected_result: editExpectedResult.trim() || null,
        actual_result: editActualResult.trim() || null,
        steps_to_reproduce: editStepsToReproduce.trim() || null,
        environment_device: editDevice.trim() || null,
        environment_browser: editBrowser.trim() || null,
        environment_app_version: editAppVersion.trim() || null,
      })
      .eq('id', issue.id)

    setSavingEdit(false)
    if (error) {
      setEditError(error.message)
    } else {
      setEditModalOpen(false)
      invalidateProjectCache(issue.project_id)
      load()
    }
  }

  const handleUploadAttachment = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (attachmentInputRef.current) attachmentInputRef.current.value = ''
    if (!file || !issue || !user) return

    setUploadingAttachment(true)
    setAttachmentError(null)
    try {
      await saveIssueAttachment(file, issue.project_id, issue.id, user.id)
      load()
    } catch (err) {
      setAttachmentError(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setUploadingAttachment(false)
    }
  }

  const promptDeleteAttachment = (attachmentId: string, fileName: string) => {
    setConfirmModal({
      open: true,
      title: 'Delete Attachment',
      description: `Are you sure you want to delete "${fileName}"? This action cannot be undone.`,
      confirmLabel: 'Delete',
      variant: 'danger',
      onConfirm: async () => {
        setConfirmModal((prev) => ({ ...prev, isLoading: true }))
        const { error } = await supabase.from('issue_attachments').delete().eq('id', attachmentId)
        setConfirmModal((prev) => ({ ...prev, open: false, isLoading: false }))
        if (error) {
          setAttachmentError(error.message)
          return
        }
        const attachment = attachments.find((a) => a.id === attachmentId)
        if (attachment) {
          try { await removeAttachmentFile(attachment.storage_path) }
          catch { setAttachmentError('Attachment removed from the issue, but file cleanup failed.') }
        }
        setAttachments((prev) => prev.filter((a) => a.id !== attachmentId))
      },
    })
  }

  const handleDeleteIssue = () => {
    if (!issue) return
    const projectKey = activeProject?.key ?? 'TASK'
    const issueCode = `${projectKey}-${issue.issue_number}`
    setConfirmModal({
      open: true,
      title: 'Delete Task',
      description: `Are you sure you want to delete [${issueCode}]: "${issue.title}"? All comments, attachments, and QA verification logs will be permanently deleted.`,
      confirmLabel: 'Delete Task',
      variant: 'danger',
      onConfirm: async () => {
        setConfirmModal((prev) => ({ ...prev, isLoading: true }))
        const { error } = await supabase.from('issues').delete().eq('id', issue.id)
        if (error) {
          setConfirmModal((prev) => ({ ...prev, open: false, isLoading: false }))
          setActionError(error.message)
          return
        }
        invalidateProjectCache(issue.project_id)
        setConfirmModal((prev) => ({ ...prev, open: false, isLoading: false }))
        navigate(returnQueue.to)
      },
    })
  }

  if (loadError && !issue) {
    return <div className="p-lg"><LoadError message={loadError} onRetry={() => void load()} /></div>
  }

  if (loading && !issue) {
    return (
      <div className="flex min-h-screen bg-surface">
        <Sidebar />
        <div className="flex flex-1 flex-col min-w-0">
          <TopBar />
          <main className="flex-1 p-lg flex items-center justify-center">
            <div className="flex items-center gap-sm text-body-md text-on-surface-variant font-mono">
              <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              Loading ticket record…
            </div>
          </main>
        </div>
      </div>
    )
  }

  if (notFound || !issue) {
    return (
      <div className="flex min-h-screen bg-surface">
        <Sidebar />
        <div className="flex flex-1 flex-col min-w-0">
          <TopBar />
          <main className="flex-1 p-lg">
            <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-xl text-center">
              <AlertCircle size={32} className="mx-auto mb-sm text-error" />
              <h2 className="text-headline-md font-bold text-on-surface">Issue Not Found</h2>
              <p className="mt-xs text-body-md text-on-surface-variant">
                This issue does not exist in this project or you do not have permission to view it.
              </p>
              <div className="mt-md">
                <Link
                  to={returnQueue.to}
                  className="inline-flex items-center gap-xs rounded-md bg-primary px-md py-sm text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors"
                >
                  Return to {returnQueue.label}
                </Link>
              </div>
            </div>
          </main>
        </div>
      </div>
    )
  }

  const activeProject = project || currentProject
  const myRole = members.find((m) => m.user_id === user?.id)?.role
  const isOwner = myRole === 'OWNER'
  const assigneeMember = members.find((m) => m.user_id === issue.assignee_id)
  const isAssignee = issue.assignee_id === user?.id
  const canDev = isAssignee && canDevelopIssues(myRole)
  const isDone = issue.status === 'DONE'
  const isReporter = issue.reporter_id === user?.id
  // QA verification is reserved for the reporter alone — not the owner, not
  // QA-role members, no one else. Only the person who filed the report can
  // record a pass/fail result on it.
  const canQa = isReporter
  const canManageIssue = !isDone && (isOwner || isReporter)
  const canDeleteIssue = isReporter || isOwner
  const canInteract =
    isOwner ||
    isReporter ||
    issue.assignee_id === user?.id ||
    (myRole === 'QA' && (issue.status === 'FOR_TESTING' || issue.status === 'FAILED'))

  const PriorityInfo = priorityConfig[issue.priority]
  const StatusInfo = statusConfig[issue.status]
  const PriorityIcon = PriorityInfo.icon
  const ticketAnchor = `[${activeProject?.key ?? 'TASK'}-${issue.issue_number}]`

  const currentStepIdx = (() => {
    switch (issue.status) {
      case 'OPEN':
        return 0
      case 'IN_PROGRESS':
        return 1
      case 'FOR_TESTING':
      case 'FAILED':
        return 2
      case 'PASSED':
        return 3
      case 'DONE':
        return 4
      default:
        return 0
    }
  })()

  return (
    <div className="flex min-h-screen bg-surface">
      <Sidebar />

      <div className="flex flex-1 flex-col min-w-0">
        <TopBar />

        <main className="mx-auto w-full max-w-[1200px] flex-1 px-md py-md lg:px-lg lg:py-lg">
          {/* Breadcrumb */}
          <div className="mb-sm flex items-center gap-xs text-body-md text-on-surface-variant">
            <Link to={returnQueue.to} className="font-medium text-on-surface-variant hover:text-primary transition-colors">
              {returnQueue.label}
            </Link>
            <ChevronRight size={14} className="text-on-surface-variant" />
            <span className="font-mono text-code-xs font-semibold text-on-surface">
              {ticketAnchor}
            </span>
          </div>

          {/* Calm Issue Header + Embedded Compact Workflow Track */}
          <div className="mb-md overflow-hidden rounded-lg border border-outline-variant bg-surface-container-lowest">
            <div className="flex flex-col gap-sm p-md lg:flex-row lg:items-start lg:justify-between lg:gap-md">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-xs">
                  <span className="rounded bg-primary-fixed px-xs py-0.5 font-mono text-code-xs font-semibold text-on-primary-fixed">
                    {ticketAnchor}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-sm py-0.5 text-label-md font-semibold ${StatusInfo.badgeClass}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${StatusInfo.dotClass}`} />
                    {StatusInfo.label}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-sm py-0.5 text-label-md font-semibold ${PriorityInfo.badgeClass}`}
                  >
                    <PriorityIcon size={13} className={PriorityInfo.iconClass} />
                    {PriorityInfo.label}
                  </span>
                </div>
                <h1
                  className={`mt-sm text-headline-lg font-bold tracking-tight break-words ${
                    isDone ? 'text-on-surface-variant line-through' : 'text-on-surface'
                  }`}
                >
                  {issue.title}
                </h1>
              </div>

              <div className="flex shrink-0 items-center gap-xs">
                {canManageIssue && (
                  <button
                    type="button"
                    onClick={openEditModal}
                    className="inline-flex h-9 shrink-0 items-center gap-xs whitespace-nowrap rounded-md border border-outline-variant bg-surface-container-lowest px-md text-body-md font-medium text-on-surface hover:bg-surface-container transition-colors"
                  >
                    <Pencil size={14} className="text-on-surface-variant" />
                    <span>Edit</span>
                  </button>
                )}
                {canDeleteIssue && (
                  <button
                    type="button"
                    onClick={handleDeleteIssue}
                    className="inline-flex h-9 shrink-0 items-center gap-xs whitespace-nowrap rounded-md border border-outline-variant bg-surface-container-lowest px-md text-body-md font-medium text-error hover:bg-rose-500/10 hover:border-rose-600/30 transition-colors"
                  >
                    <Trash2 size={14} />
                    <span>Delete</span>
                  </button>
                )}
              </div>
            </div>

            {/* Compact Calm 5-Stage Workflow Progress Track */}
            <ol
              aria-label="Issue workflow stages"
              className="grid grid-cols-2 gap-xs border-t border-outline-variant bg-surface-container-low px-md py-sm sm:grid-cols-5"
            >
              {workflowSteps.map((step, idx) => {
                const isPassed = idx < currentStepIdx || (isDone && idx === currentStepIdx)
                const isCurrent = idx === currentStepIdx && !isDone
                const isFailureState = step.status === 'FOR_TESTING' && issue.status === 'FAILED'

                return (
                  <li
                    key={step.status}
                    aria-current={isCurrent ? 'step' : undefined}
                    className={`flex items-center gap-xs rounded-md px-sm py-xs text-label-md transition-colors ${
                      isCurrent
                        ? isFailureState
                          ? 'bg-rose-500/12 font-semibold text-rose-900'
                          : 'bg-primary-fixed/60 font-semibold text-primary'
                        : isPassed
                          ? 'font-medium text-on-surface'
                          : 'text-on-surface-variant'
                    }`}
                  >
                    {isPassed ? (
                      <Check size={14} className="shrink-0 text-emerald-700" />
                    ) : isCurrent && isFailureState ? (
                      <XCircle size={14} className="shrink-0 text-rose-600" />
                    ) : isCurrent ? (
                      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-primary" />
                    ) : (
                      <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-outline" />
                    )}
                    <span className="truncate">
                      {isFailureState ? issueStatusLabels.FAILED : step.label}
                    </span>
                  </li>
                )
              })}
            </ol>
          </div>

          <LoadError message={loadError} onRetry={() => void load()} />
          {pendingEvidence.length > 0 && (
            <div role="alert" className="mb-md rounded-md border border-error/30 bg-error-container p-md text-on-error-container">
              <p>The issue or QA result was saved, but these files were not attached: {pendingEvidence.flatMap((batch) => batch.files).map((file) => file.name).join(', ')}.</p>
              <button type="button" disabled={uploadingAttachment} onClick={() => void retryEvidence()} className="mt-sm underline disabled:opacity-50">
                {uploadingAttachment ? 'Retrying uploads...' : 'Retry failed uploads'}
              </button>
            </div>
          )}
          {actionError && (
            <div className="mb-md flex items-center gap-xs rounded-md border border-rose-600/30 bg-rose-500/10 p-sm text-body-md text-rose-900">
              <AlertCircle size={16} className="shrink-0" />
              <span>{actionError}</span>
            </div>
          )}

          {/* Workbench Split Layout */}
          <div className="grid grid-cols-1 gap-md lg:grid-cols-3">
            {/* Primary Workbench Column (Left 2 cols) */}
            <div className="flex flex-col gap-md lg:col-span-2">
              {/* Primary Action Surface */}
              {issue.status === 'FOR_TESTING' && (
                <div className="rounded-lg border border-primary/35 bg-surface-container-lowest p-md">
                  <div className="mb-sm flex flex-wrap items-center justify-between gap-xs border-b border-outline-variant pb-xs">
                    <div className="flex items-center gap-xs">
                      <FlaskConical size={16} className="text-primary shrink-0" />
                      <h2 className="text-body-md font-semibold text-on-surface">
                        QA Verification
                      </h2>
                    </div>
                    <span className="rounded-full border border-amber-600/30 bg-amber-500/10 px-sm py-0.5 text-label-md font-semibold text-amber-800">
                      Awaiting QA
                    </span>
                  </div>

                  {canQa ? (
                    <div className="space-y-sm">
                      <p className="text-body-md text-on-surface-variant">
                        Verify the reproduction steps against the latest build, then record your notes, evidence, and outcome.
                      </p>

                      <div>
                        <label className="mb-xs block text-label-md font-semibold text-on-surface">
                          Verification notes
                        </label>
                        <textarea
                          value={verification}
                          onChange={(e) => setVerification(e.target.value)}
                          rows={3}
                          placeholder="e.g. Verified on latest build in Chrome. Reproduction steps no longer trigger the error."
                          className="w-full rounded-md border border-outline-variant bg-surface-container-low p-sm font-sans text-body-md text-on-surface outline-none focus:border-primary focus:bg-surface-container-lowest transition-colors"
                        />
                      </div>

                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-xs">
                          <button
                            type="button"
                            onClick={() => verificationFileInputRef.current?.click()}
                            className="inline-flex h-9 items-center gap-xs whitespace-nowrap rounded-md border border-outline-variant bg-surface-container-low px-sm text-label-md font-semibold text-on-surface hover:bg-surface-container transition-colors"
                          >
                            <Paperclip size={14} className="text-on-surface-variant" />
                            <span>Attach evidence</span>
                          </button>
                          <span className="text-label-md text-on-surface-variant">Screenshots or logs · Max 50 MB</span>
                        </div>
                        <input
                          ref={verificationFileInputRef}
                          type="file"
                          multiple
                          className="hidden"
                          onChange={handleVerificationFilesSelected}
                        />

                        {verificationFileError && (
                          <p className="mt-xs text-body-md text-error">{verificationFileError}</p>
                        )}

                        {verificationFiles.length > 0 && (
                          <div className="mt-xs flex flex-wrap gap-xs">
                            {verificationFiles.map((file, i) => (
                              <div
                                key={`${file.name}-${i}`}
                                className="flex items-center gap-xs rounded border border-outline-variant bg-surface-container-low px-xs py-0.5 font-mono text-code-xs text-on-surface"
                              >
                                <FileText size={12} className="text-on-surface-variant shrink-0" />
                                <span className="max-w-[160px] truncate">{file.name}</span>
                                <span className="text-on-surface-variant">({formatBytes(file.size)})</span>
                                <button
                                  type="button"
                                  onClick={() => removeVerificationFile(i)}
                                  className="text-on-surface-variant hover:text-error"
                                  title="Remove"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="pt-xs flex flex-col sm:flex-row gap-sm">
                        <button
                          type="button"
                          disabled={verifying}
                          onClick={() => handleQaVerify('PASSED')}
                          className="flex h-9 flex-1 items-center justify-center gap-xs whitespace-nowrap rounded-md bg-emerald-600 px-md text-body-md font-semibold text-white hover:bg-emerald-700 transition-colors disabled:opacity-50"
                        >
                          <CircleCheck size={16} />
                          <span>{verifying ? 'Recording…' : 'Pass Verification'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={verifying}
                          onClick={() => handleQaVerify('FAILED')}
                          className="flex h-9 flex-1 items-center justify-center gap-xs whitespace-nowrap rounded-md bg-error px-md text-body-md font-semibold text-on-error hover:bg-rose-700 transition-colors disabled:opacity-50"
                        >
                          <XCircle size={16} />
                          <span>{verifying ? 'Recording…' : 'Fail Verification'}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-sm text-body-md text-on-surface-variant">
                      <Clock size={16} className="text-amber-700 shrink-0" />
                      <span>
                        Submitted for QA verification. Only the reporter who filed this issue can record pass or fail results.
                      </span>
                    </div>
                  )}
                </div>
              )}

              {issue.status === 'FAILED' && (
                <div className="rounded-lg border border-rose-600/30 bg-rose-500/5 p-md">
                  <div className="mb-xs flex flex-wrap items-center justify-between gap-xs">
                    <div className="flex items-center gap-xs text-rose-900">
                      <XCircle size={16} className="text-rose-700 shrink-0" />
                      <h2 className="text-body-md font-semibold">
                        QA Verification Failed
                      </h2>
                    </div>
                    {latestFailure && (
                      <span className="font-mono text-code-xs text-rose-800">
                        {new Date(latestFailure.verified_at).toLocaleString()}
                      </span>
                    )}
                  </div>

                  {latestFailure?.failure_reason ? (
                    <div className="mt-xs rounded-md border border-rose-600/25 bg-surface-container-lowest p-sm text-body-md text-on-surface">
                      <p className="mb-xs text-label-md font-semibold text-rose-800">
                        Failure notes
                      </p>
                      <p className="whitespace-pre-line">{latestFailure.failure_reason}</p>
                    </div>
                  ) : (
                    <p className="text-body-md text-rose-900">
                      QA marked this fix as failed. Review the evidence below and resume development.
                    </p>
                  )}

                  {latestFailureAttachments.length > 0 && (
                    <div className="mt-sm">
                      <p className="mb-xs text-label-md font-semibold text-rose-900">
                        Attached failure evidence ({latestFailureAttachments.length})
                      </p>
                      <div className="flex flex-wrap gap-xs">
                        {latestFailureAttachments.map((a) =>
                          isImageAttachment(a.mime_type, a.file_name) ? (
                            <button
                              key={a.id}
                              type="button"
                              onClick={() =>
                                setPreviewImage({
                                  url: a.url,
                                  title: a.file_name,
                                  size: formatBytes(a.file_size_bytes),
                                })
                              }
                              className="group relative block overflow-hidden rounded border border-rose-600/30 bg-surface-container-lowest focus:outline-none focus:ring-2 focus:ring-rose-500 cursor-pointer text-left"
                              title="Click to preview image"
                            >
                              <img
                                src={a.url}
                                alt={a.file_name}
                                className="h-16 w-24 object-cover group-hover:scale-105 transition-transform"
                              />
                            </button>
                          ) : (
                            <a
                              key={a.id}
                              href={a.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-xs rounded border border-rose-600/30 bg-surface-container-lowest px-sm py-xs font-mono text-code-xs text-on-surface hover:underline"
                            >
                              <FileText size={14} className="text-rose-700" />
                              <span className="truncate max-w-[140px]">{a.file_name}</span>
                            </a>
                          ),
                        )}
                      </div>
                    </div>
                  )}

                  {canDev && (
                    <div className="mt-sm border-t border-rose-600/20 pt-sm flex justify-end">
                      <button
                        type="button"
                        disabled={transitioning}
                        onClick={() => updateStatus('IN_PROGRESS')}
                        className="inline-flex h-9 shrink-0 items-center gap-xs whitespace-nowrap rounded-md bg-primary px-md text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors disabled:opacity-50"
                      >
                        <RotateCcw size={14} />
                        <span>Resume Development</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {issue.status === 'PASSED' && (
                <div className="rounded-lg border border-emerald-600/30 bg-emerald-500/10 p-md flex flex-col sm:flex-row sm:items-center sm:justify-between gap-sm">
                  <div className="min-w-0">
                    <div className="flex items-center gap-xs text-emerald-900">
                      <CircleCheck size={16} className="text-emerald-700 shrink-0" />
                      <h2 className="text-body-md font-semibold">
                        QA Verification Passed
                      </h2>
                    </div>
                    <p className="mt-xs text-body-md text-emerald-900">
                      All verification checks passed. Ready for final closure by the reporter or project owner.
                    </p>
                  </div>
                  {(isOwner || isReporter) && (
                    <button
                      type="button"
                      disabled={transitioning}
                      onClick={() => updateStatus('DONE')}
                      className="inline-flex h-9 shrink-0 items-center justify-center gap-xs whitespace-nowrap rounded-md bg-emerald-700 px-md text-body-md font-semibold text-white hover:bg-emerald-800 transition-colors disabled:opacity-50"
                    >
                      <Check size={16} />
                      <span>Close Ticket</span>
                    </button>
                  )}
                </div>
              )}

              {issue.status === 'OPEN' && (
                <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-md flex flex-col sm:flex-row sm:items-center sm:justify-between gap-sm">
                  <div className="min-w-0">
                    <h2 className="text-body-md font-semibold text-on-surface">
                      {isAssignee ? 'Assigned to you' : 'Ready to start'}
                    </h2>
                    <p className="mt-0.5 text-body-md text-on-surface-variant">
                      {isAssignee
                        ? 'Move this issue to In Progress once you start working on the fix.'
                        : assigneeMember
                          ? `Assigned to ${assigneeMember.full_name ?? 'developer'}. Waiting for development to start.`
                          : 'No assignee yet. Assign a developer to start working on this issue.'}
                    </p>
                  </div>
                  {canDev && (
                    <button
                      type="button"
                      disabled={transitioning}
                      onClick={() => updateStatus('IN_PROGRESS')}
                      className="inline-flex h-9 shrink-0 items-center justify-center gap-xs whitespace-nowrap rounded-md bg-primary px-md text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors disabled:opacity-50"
                    >
                      <Code2 size={16} />
                      <span>Start Development</span>
                    </button>
                  )}
                </div>
              )}

              {issue.status === 'IN_PROGRESS' && (
                <div className="rounded-lg border border-sky-600/30 bg-sky-500/5 p-md flex flex-col sm:flex-row sm:items-center sm:justify-between gap-sm">
                  <div className="min-w-0">
                    <h2 className="text-body-md font-semibold text-sky-900">
                      Development in progress
                    </h2>
                    <p className="mt-0.5 text-body-md text-on-surface-variant">
                      {isAssignee
                        ? 'Once your fix is ready to verify, submit this ticket for QA testing.'
                        : `Currently being worked on by ${assigneeMember?.full_name ?? 'the assigned developer'}.`}
                    </p>
                  </div>
                  {canDev && (
                    <button
                      type="button"
                      disabled={transitioning}
                      onClick={() => updateStatus('FOR_TESTING')}
                      className="inline-flex h-9 shrink-0 items-center justify-center gap-xs whitespace-nowrap rounded-md bg-primary px-md text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors disabled:opacity-50"
                    >
                      <FlaskConical size={16} />
                      <span>Submit for Testing</span>
                    </button>
                  )}
                </div>
              )}

              {issue.status === 'DONE' && (
                <div className="rounded-lg border border-emerald-600/30 bg-emerald-500/10 p-md flex items-center gap-sm">
                  <CircleCheck size={18} className="text-emerald-700 shrink-0" />
                  <div>
                    <h2 className="text-body-md font-semibold text-emerald-900">Completed and closed</h2>
                    <p className="text-body-md text-emerald-800">
                      All verification stages passed and this ticket is closed.
                    </p>
                  </div>
                </div>
              )}

              {/* Unified Specification Card */}
              <div className="overflow-hidden rounded-lg border border-outline-variant bg-surface-container-lowest divide-y divide-outline-variant">
                <section className="p-md">
                  <h2 className="mb-xs text-label-md font-semibold text-on-surface-variant">
                    Description
                  </h2>
                  <div className="text-body-md leading-relaxed text-on-surface whitespace-pre-line">
                    {issue.description || (
                      <span className="text-on-surface-variant italic">No description provided.</span>
                    )}
                  </div>
                </section>

                <section className="p-md">
                  <h2 className="mb-xs text-label-md font-semibold text-on-surface-variant">
                    Steps to reproduce
                  </h2>
                  {issue.steps_to_reproduce ? (
                    <div className="rounded-md border border-outline-variant bg-surface-container-low p-sm text-body-md leading-relaxed text-on-surface whitespace-pre-line">
                      {issue.steps_to_reproduce}
                    </div>
                  ) : (
                    <p className="text-body-md text-on-surface-variant italic">
                      No reproduction steps provided.
                    </p>
                  )}
                </section>

                <div className="grid grid-cols-1 divide-y divide-outline-variant sm:grid-cols-2 sm:divide-y-0 sm:divide-x">
                  <section className="p-md">
                    <div className="mb-xs flex items-center gap-xs">
                      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-600" />
                      <h2 className="text-label-md font-semibold text-emerald-800">
                        Expected outcome
                      </h2>
                    </div>
                    <div className="text-body-md leading-relaxed text-on-surface whitespace-pre-line">
                      {issue.expected_result || (
                        <span className="text-on-surface-variant italic">Not documented</span>
                      )}
                    </div>
                  </section>

                  <section className="p-md">
                    <div className="mb-xs flex items-center gap-xs">
                      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-rose-600" />
                      <h2 className="text-label-md font-semibold text-rose-800">
                        Actual failure
                      </h2>
                    </div>
                    <div className="text-body-md leading-relaxed text-on-surface whitespace-pre-line">
                      {issue.actual_result || (
                        <span className="text-on-surface-variant italic">Not documented</span>
                      )}
                    </div>
                  </section>
                </div>

                {(issue.environment_device ||
                  issue.environment_browser ||
                  issue.environment_app_version) && (
                  <section className="p-md">
                    <h2 className="mb-sm text-label-md font-semibold text-on-surface-variant">
                      Environment
                    </h2>
                    <div className="grid grid-cols-1 gap-xs sm:grid-cols-3">
                      <div className="rounded-md border border-outline-variant bg-surface-container-low p-sm">
                        <span className="block text-label-md text-on-surface-variant">
                          Device / OS
                        </span>
                        <span className="mt-0.5 block font-mono text-code-sm font-medium text-on-surface">
                          {issue.environment_device || '—'}
                        </span>
                      </div>
                      <div className="rounded-md border border-outline-variant bg-surface-container-low p-sm">
                        <span className="block text-label-md text-on-surface-variant">
                          Browser
                        </span>
                        <span className="mt-0.5 block font-mono text-code-sm font-medium text-on-surface">
                          {issue.environment_browser || '—'}
                        </span>
                      </div>
                      <div className="rounded-md border border-outline-variant bg-surface-container-low p-sm">
                        <span className="block text-label-md text-on-surface-variant">
                          App version
                        </span>
                        <span className="mt-0.5 block font-mono text-code-sm font-medium text-on-surface">
                          {issue.environment_app_version || '—'}
                        </span>
                      </div>
                    </div>
                  </section>
                )}
              </div>

              {/* Deadlines (only shown prominently when scheduled) & Collapsible History */}
              {(deadlineMode(issue) !== 'none' || deadlineHistory.length > 0) && (
                <div className="-mb-md">
                  {deadlineMode(issue) !== 'none' && <DeadlineSummary issue={issue} />}
                  <DeadlineHistoryPanel entries={deadlineHistory} members={members} />
                </div>
              )}

              {/* Attachments */}
              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-md">
                <div className="mb-sm flex items-center justify-between border-b border-outline-variant pb-xs">
                  <div className="flex items-center gap-xs">
                    <Paperclip size={15} className="text-on-surface-variant shrink-0" />
                    <h2 className="text-body-md font-semibold text-on-surface">
                      Evidence & attachments
                    </h2>
                    <span className="rounded-full bg-surface-container px-xs py-0.5 font-mono text-code-xs text-on-surface-variant">
                      {attachments.length}
                    </span>
                  </div>
                  {canManageIssue && (
                    <div className="flex items-center gap-xs">
                      <button
                        type="button"
                        disabled={uploadingAttachment}
                        onClick={() => attachmentInputRef.current?.click()}
                        className="inline-flex h-8 shrink-0 items-center gap-xs whitespace-nowrap rounded-md border border-outline-variant bg-surface-container-low px-sm text-label-md font-semibold text-on-surface hover:bg-surface-container transition-colors disabled:opacity-50"
                      >
                        <UploadCloud size={13} />
                        <span>{uploadingAttachment ? 'Uploading…' : 'Upload'}</span>
                      </button>
                      <input
                        ref={attachmentInputRef}
                        type="file"
                        className="hidden"
                        onChange={handleUploadAttachment}
                      />
                    </div>
                  )}
                </div>

                {attachmentError && (
                  <p className="my-xs text-body-md text-error">{attachmentError}</p>
                )}

                {attachments.length === 0 ? (
                  <p className="text-body-md text-on-surface-variant italic">
                    No attachments uploaded yet.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-xs sm:grid-cols-2">
                    {attachments.map((a) => (
                      <div
                        key={a.id}
                        className="flex items-center justify-between gap-xs rounded-md border border-outline-variant bg-surface-container-low p-xs hover:bg-surface-container transition-colors"
                      >
                        <div className="flex min-w-0 items-center gap-xs">
                          {isImageAttachment(a.mime_type, a.file_name) ? (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewImage({
                                  url: a.url,
                                  title: a.file_name,
                                  size: formatBytes(a.file_size_bytes),
                                  uploader: a.uploader?.full_name ?? undefined,
                                })
                              }
                              className="group shrink-0 overflow-hidden rounded border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary cursor-pointer"
                              title="Click to preview image"
                            >
                              <img
                                src={a.url}
                                alt={a.file_name}
                                className="h-9 w-9 object-cover group-hover:scale-110 transition-transform"
                              />
                            </button>
                          ) : (
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-outline-variant bg-surface-container text-on-surface-variant">
                              <FileText size={16} />
                            </div>
                          )}
                          <div className="min-w-0">
                            {isImageAttachment(a.mime_type, a.file_name) ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewImage({
                                    url: a.url,
                                    title: a.file_name,
                                    size: formatBytes(a.file_size_bytes),
                                    uploader: a.uploader?.full_name ?? undefined,
                                  })
                                }
                                className="block truncate font-mono text-code-xs font-semibold text-on-surface hover:text-primary transition-colors text-left cursor-pointer"
                                title="Click to preview image"
                              >
                                {a.file_name}
                              </button>
                            ) : (
                              <a
                                href={a.url}
                                target="_blank"
                                rel="noreferrer"
                                className="block truncate font-mono text-code-xs font-semibold text-on-surface hover:text-primary transition-colors"
                              >
                                {a.file_name}
                              </a>
                            )}
                            <p className="text-label-md text-on-surface-variant">
                              {formatBytes(a.file_size_bytes)}{a.uploader?.full_name ? ` · ${a.uploader.full_name}` : ''}
                            </p>
                          </div>
                        </div>

                        {canManageIssue && (
                          <button
                            type="button"
                            onClick={() => promptDeleteAttachment(a.id, a.file_name)}
                            className="p-xs text-on-surface-variant hover:text-error transition-colors"
                            title="Delete file"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Activity & Comments */}
              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-md">
                <div className="mb-md flex flex-wrap items-center justify-between gap-xs border-b border-outline-variant pb-xs">
                  <div className="flex items-center gap-xs">
                    <MessageSquare size={15} className="text-on-surface-variant shrink-0" />
                    <h2 className="text-body-md font-semibold text-on-surface">
                      Activity & comments
                    </h2>
                  </div>
                  <span className="text-label-md text-on-surface-variant">
                    {comments.length} {comments.length === 1 ? 'comment' : 'comments'} · {activity.length} {activity.length === 1 ? 'event' : 'events'}
                  </span>
                </div>

                {/* Comment Entry Form */}
                {isDone ? (
                  <p className="mb-md text-body-md text-on-surface-variant">
                    This ticket is closed. Comments are locked.
                  </p>
                ) : !canInteract ? (
                  <p className="mb-md text-body-md text-on-surface-variant">
                    Only the assignee, reporter, or project owner can add comments.
                  </p>
                ) : (
                  <form onSubmit={handlePostComment} className="mb-md">
                    <div className="flex gap-sm">
                      <Avatar
                        name={profile?.full_name}
                        avatarUrl={profile?.avatar_url}
                        size={32}
                        className="shrink-0"
                      />
                      <div className="flex-1">
                        <textarea
                          value={comment}
                          onChange={(e) => setComment(e.target.value)}
                          rows={2}
                          placeholder="Add notes, test updates, or questions…"
                          className="w-full rounded-md border border-outline-variant bg-surface-container-low p-sm text-body-md text-on-surface outline-none focus:border-primary focus:bg-surface-container-lowest transition-colors"
                        />
                        <div className="mt-xs flex justify-end">
                          <button
                            type="submit"
                            disabled={postingComment || !comment.trim()}
                            className="inline-flex h-9 items-center gap-xs whitespace-nowrap rounded-md bg-primary px-md text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors disabled:opacity-50"
                          >
                            <span>{postingComment ? 'Posting…' : 'Post Comment'}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </form>
                )}

                {/* Chronological Timeline */}
                <div className="space-y-sm">
                  {[
                    ...comments.map((c) => ({ type: 'comment' as const, at: c.created_at, data: c })),
                    ...activity.map((a) => ({ type: 'activity' as const, at: a.created_at, data: a })),
                  ]
                    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
                    .map((entry) =>
                      entry.type === 'comment' ? (
                        <div
                          key={entry.data.id}
                          className="rounded-md border border-outline-variant bg-surface-container-low p-sm"
                        >
                          <div className="mb-xs flex flex-wrap items-center justify-between gap-xs">
                            <div className="flex items-center gap-xs">
                              <Avatar
                                name={entry.data.author?.full_name}
                                avatarUrl={entry.data.author?.avatar_url}
                                size={20}
                              />
                              <span className="text-body-md font-semibold text-on-surface">
                                {entry.data.author?.full_name ?? 'Unknown'}
                              </span>
                            </div>
                            <span className="font-mono text-code-xs text-on-surface-variant">
                              {new Date(entry.data.created_at).toLocaleString()}
                            </span>
                          </div>
                          <p className="text-body-md text-on-surface whitespace-pre-line pl-6">
                            {entry.data.content}
                          </p>
                        </div>
                      ) : (
                        <div
                          key={entry.data.id}
                          className="flex items-center justify-between gap-sm rounded-md border border-outline-variant/70 bg-surface-container-lowest px-sm py-xs text-label-md text-on-surface-variant"
                        >
                          <div className="flex min-w-0 items-center gap-xs">
                            <Code2 size={13} className="text-on-surface-variant shrink-0" />
                            <span className="break-words">
                              <strong className="font-semibold text-on-surface">
                                {entry.data.actor?.full_name ?? 'System'}
                              </strong>{' '}
                              {activityText[entry.data.action]?.(entry.data) ?? entry.data.action}
                            </span>
                          </div>
                          <span className="font-mono text-code-xs text-on-surface-variant shrink-0">
                            {new Date(entry.data.created_at).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      ),
                    )}

                  {comments.length === 0 && activity.length === 0 && (
                    <p className="text-body-md text-on-surface-variant italic">
                      No activity recorded on this issue yet.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Unified Calm Details Rail (Right 1 col) */}
            <aside className="flex flex-col gap-md">
              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-md">
                <h2 className="mb-sm border-b border-outline-variant pb-xs text-body-md font-semibold text-on-surface">
                  Details
                </h2>

                <dl className="space-y-md text-body-md">
                  <div>
                    <dt className="mb-xs text-label-md font-medium text-on-surface-variant">
                      Assignee
                    </dt>
                    <dd>
                      {assigneeMember ? (
                        <div className="flex items-center gap-xs rounded-md border border-outline-variant bg-surface-container-low p-xs">
                          <Avatar
                            name={assigneeMember.full_name}
                            avatarUrl={assigneeMember.avatar_url}
                            size={24}
                          />
                          <div className="min-w-0">
                            <p className="truncate text-body-md font-medium text-on-surface">
                              {assigneeMember.full_name ?? 'Unnamed'}
                            </p>
                            <p className="text-label-md capitalize text-on-surface-variant">
                              {assigneeMember.role.toLowerCase()}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="rounded-md border border-dashed border-outline-variant p-xs text-body-md text-on-surface-variant italic">
                          Unassigned
                        </div>
                      )}
                    </dd>
                  </div>

                  <div>
                    <dt className="mb-xs text-label-md font-medium text-on-surface-variant">
                      Reporter & QA verifier
                    </dt>
                    <dd>
                      <div className="flex items-center gap-xs rounded-md border border-outline-variant bg-surface-container-low p-xs">
                        <Avatar
                          name={reporter?.full_name}
                          avatarUrl={reporter?.avatar_url}
                          size={24}
                        />
                        <div className="min-w-0">
                          <p className="truncate text-body-md font-medium text-on-surface">
                            {reporter?.full_name ?? 'Unknown'}
                          </p>
                          <p className="text-label-md text-on-surface-variant">
                            Verifies fixes
                          </p>
                        </div>
                      </div>
                    </dd>
                  </div>

                  <div className="space-y-xs border-t border-outline-variant pt-sm">
                    <div className="flex items-center justify-between gap-sm">
                      <dt className="text-label-md text-on-surface-variant">Project</dt>
                      <dd className="truncate text-body-md font-medium text-on-surface" title={activeProject?.name}>
                        {activeProject?.name ?? '—'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-sm">
                      <dt className="text-label-md text-on-surface-variant">Deadline</dt>
                      <dd className="text-body-md font-medium text-on-surface">
                        {deadlineMode(issue) === 'none'
                          ? 'None'
                          : deadlineMode(issue) === 'stages'
                            ? 'Stage deadlines'
                            : 'Single deadline'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-sm">
                      <dt className="text-label-md text-on-surface-variant">Created</dt>
                      <dd className="font-mono text-code-xs text-on-surface">
                        {new Date(issue.created_at).toLocaleDateString()}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-sm">
                      <dt className="text-label-md text-on-surface-variant">Updated</dt>
                      <dd className="font-mono text-code-xs text-on-surface">
                        {new Date(issue.updated_at).toLocaleDateString()}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-sm">
                      <dt className="text-label-md text-on-surface-variant">Ticket key</dt>
                      <dd className="font-mono text-code-xs font-semibold text-primary">
                        {ticketAnchor}
                      </dd>
                    </div>
                  </div>
                </dl>
              </div>
            </aside>
          </div>
        </main>
      </div>

      {/* Edit Issue Modal */}
      {editModalOpen && (
        <div ref={editDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Edit issue" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-md animate-in fade-in duration-100">
          <div
            className="fixed inset-0"
            onClick={() => !savingEdit && setEditModalOpen(false)}
          />
          <div className="relative z-10 flex max-h-[90vh] w-full max-w-[720px] flex-col overflow-hidden rounded-lg border border-outline-variant bg-surface-container-lowest shadow-sm">
            <div className="flex items-center justify-between gap-sm border-b border-outline-variant px-md py-sm">
              <div className="flex min-w-0 items-center gap-xs">
                <Pencil size={15} className="shrink-0 text-primary" />
                <h2 className="text-body-lg font-semibold text-on-surface">
                  Edit issue
                </h2>
                <span className="rounded bg-primary-fixed px-xs py-0.5 font-mono text-code-xs font-semibold text-on-primary-fixed">
                  {ticketAnchor}
                </span>
              </div>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => setEditModalOpen(false)}
                title="Close"
                aria-label="Close edit issue dialog"
                className="rounded p-xs text-on-surface-variant hover:bg-surface-container hover:text-on-surface transition-colors"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="flex flex-1 flex-col overflow-hidden">
              <div className="flex-1 overflow-y-auto p-md space-y-lg">
                {editError && (
                  <div role="alert" className="flex items-center gap-xs rounded-md border border-rose-600/30 bg-rose-500/10 p-sm text-body-md text-rose-900">
                    <AlertCircle size={16} className="shrink-0" />
                    <span>{editError}</span>
                  </div>
                )}

                {/* 1. Core Basics */}
                <section className="space-y-sm">
                  <h3 className="text-label-md font-semibold text-on-surface-variant">
                    Basics
                  </h3>

                  <div>
                    <label htmlFor="edit-title" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Title <span className="text-error">*</span>
                    </label>
                    <input
                      id="edit-title"
                      type="text"
                      required
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                      placeholder="Short, clear summary of the issue"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-sm sm:grid-cols-2">
                    <div>
                      <label htmlFor="edit-priority" className="mb-xs block text-label-md font-semibold text-on-surface">
                        Priority
                      </label>
                      <select
                        id="edit-priority"
                        value={editPriority}
                        onChange={(e) => setEditPriority(e.target.value as IssuePriority)}
                        className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md font-medium text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                      >
                        {(Object.keys(priorityConfig) as IssuePriority[]).map((p) => (
                          <option key={p} value={p}>
                            {priorityConfig[p].label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="edit-assignee" className="mb-xs block text-label-md font-semibold text-on-surface">
                        Assignee
                      </label>
                      <select
                        id="edit-assignee"
                        value={editAssigneeId}
                        onChange={(e) => setEditAssigneeId(e.target.value)}
                        className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                      >
                        <option value="">Unassigned</option>
                        {issue.assignee_id && !members.some((m) => m.user_id === issue.assignee_id) && (
                          <option value={issue.assignee_id} disabled>Previous assignee (not a member)</option>
                        )}
                        {members.filter((m) => canDevelopIssues(m.role) || m.user_id === issue.assignee_id).map((m) => {
                          const roleLabel = m.role === 'OWNER' ? 'Owner' : m.role === 'DEVELOPER' ? 'Developer' : m.role
                          return (
                            <option key={m.user_id} value={m.user_id} disabled={!canDevelopIssues(m.role)}>
                              {m.full_name ?? 'Unnamed'} ({roleLabel}){!canDevelopIssues(m.role) ? ' — previous assignment' : ''}
                            </option>
                          )
                        })}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="edit-description" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Description
                    </label>
                    <textarea
                      id="edit-description"
                      rows={3}
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                      className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md leading-relaxed text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                      placeholder="Context, user impact, or relevant notes"
                    />
                  </div>
                </section>

                {/* 2. Reproduction Details */}
                <section className="space-y-sm border-t border-outline-variant pt-md">
                  <h3 className="text-label-md font-semibold text-on-surface-variant">
                    Reproduction
                  </h3>

                  <div>
                    <label htmlFor="edit-steps" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Steps to reproduce
                    </label>
                    <textarea
                      id="edit-steps"
                      rows={3}
                      value={editStepsToReproduce}
                      onChange={(e) => setEditStepsToReproduce(e.target.value)}
                      className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md leading-relaxed text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                      placeholder={'1. Go to...\n2. Click on...\n3. Observe error'}
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-sm sm:grid-cols-2">
                    <div>
                      <label htmlFor="edit-expected" className="mb-xs flex items-center gap-xs text-label-md font-semibold text-emerald-800">
                        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-600" />
                        <span>Expected outcome</span>
                      </label>
                      <textarea
                        id="edit-expected"
                        rows={2}
                        value={editExpectedResult}
                        onChange={(e) => setEditExpectedResult(e.target.value)}
                        className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md leading-relaxed text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                        placeholder="What should happen"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-actual" className="mb-xs flex items-center gap-xs text-label-md font-semibold text-rose-800">
                        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-rose-600" />
                        <span>Actual failure</span>
                      </label>
                      <textarea
                        id="edit-actual"
                        rows={2}
                        value={editActualResult}
                        onChange={(e) => setEditActualResult(e.target.value)}
                        className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md leading-relaxed text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                        placeholder="What actually happened"
                      />
                    </div>
                  </div>
                </section>

                {/* 3. Schedule & Deadlines */}
                <section className="space-y-sm border-t border-outline-variant pt-md">
                  <h3 className="text-label-md font-semibold text-on-surface-variant">
                    Schedule
                  </h3>
                  <DeadlineFields prefix="edit" value={editDeadlines} onChange={setEditDeadlines} timezone={editDeadlines.entry_timezone} disabled={savingEdit} />
                  {removedTargets.length > 0 && (
                    <div role="alert" className="rounded-md border border-amber-600/40 bg-amber-500/10 p-sm text-body-md text-amber-900">
                      <p className="font-semibold">Saving this deadline type removes these saved targets:</p>
                      <ul className="my-sm list-inside list-disc">
                        {removedTargets.map((key) => <li key={key}>{deadlineLabel(key, deadlineMode(issue))}: {formatSavedDeadline(issue, key, editDeadlines.entry_timezone)}</li>)}
                      </ul>
                      <label className="flex items-start gap-xs">
                        <input type="checkbox" required disabled={savingEdit} checked={reviewedRemovalKey === removalReviewKey} onChange={(event) => setReviewedRemovalKey(event.target.checked ? removalReviewKey : null)} className="mt-1 accent-primary" />
                        I understand these targets will be removed. Their previous values will remain in history.
                      </label>
                    </div>
                  )}
                </section>

                {/* 4. Environment (Optional) */}
                <section className="space-y-sm border-t border-outline-variant pt-md">
                  <h3 className="text-label-md font-semibold text-on-surface-variant">
                    Environment <span className="font-normal">(optional)</span>
                  </h3>
                  <div className="grid grid-cols-1 gap-sm sm:grid-cols-3">
                    <div>
                      <label htmlFor="edit-device" className="mb-xs block text-label-md font-medium text-on-surface">
                        Device / OS
                      </label>
                      <input
                        id="edit-device"
                        type="text"
                        value={editDevice}
                        onChange={(e) => setEditDevice(e.target.value)}
                        className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                        placeholder="e.g. Windows 11"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-browser" className="mb-xs block text-label-md font-medium text-on-surface">
                        Browser
                      </label>
                      <input
                        id="edit-browser"
                        type="text"
                        value={editBrowser}
                        onChange={(e) => setEditBrowser(e.target.value)}
                        className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                        placeholder="e.g. Chrome 124"
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-app-version" className="mb-xs block text-label-md font-medium text-on-surface">
                        App version
                      </label>
                      <input
                        id="edit-app-version"
                        type="text"
                        value={editAppVersion}
                        onChange={(e) => setEditAppVersion(e.target.value)}
                        className="w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs font-mono text-code-sm text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
                        placeholder="e.g. v2.8.0"
                      />
                    </div>
                  </div>
                </section>
              </div>

              <div className="flex items-center justify-end gap-xs border-t border-outline-variant bg-surface-container-low px-md py-sm">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditModalOpen(false)}
                  className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-md border border-outline-variant bg-surface-container-lowest px-md text-body-md font-medium text-on-surface hover:bg-surface-container transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-md bg-primary px-md text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors disabled:opacity-50"
                >
                  {savingEdit ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmModal.open}
        onClose={() => setConfirmModal((prev) => ({ ...prev, open: false }))}
        onConfirm={confirmModal.onConfirm}
        title={confirmModal.title}
        description={confirmModal.description}
        confirmLabel={confirmModal.confirmLabel}
        variant={confirmModal.variant}
        icon={confirmModal.icon}
        isLoading={confirmModal.isLoading}
      />

      <ImagePreviewModal
        image={previewImage}
        onClose={() => setPreviewImage(null)}
      />
    </div>
  )
}

export default IssueDetail
