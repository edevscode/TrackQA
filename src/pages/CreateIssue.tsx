import DeadlineFields from '../components/DeadlineFields'
import { deadlinePayload, validateDeadlines } from '../lib/deadlines'
import { useLocalDeadlineInput } from '../hooks/useLocalDeadlineInput'
import { uploadFiles } from '../lib/uploadBatch'
import { saveIssueAttachment } from '../lib/attachments'
import {
  ChevronRight,
  ChevronsUp,
  ChevronUp,
  Equal,
  ChevronDown,
  FileText,
  Save,
  UploadCloud,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent, FormEvent } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import Sidebar from '../components/Sidebar'
import TopBar from '../components/TopBar'
import ConfirmModal from '../components/ConfirmModal'
import { useAuth } from '../contexts/AuthContext'
import { useProject } from '../contexts/ProjectContext'
import { MAX_UPLOAD_BYTES } from '../lib/cloudinary'
import { supabase } from '../lib/supabase'
import type { IssuePriority, ProjectRole, Project } from '../lib/database.types'
import { canDevelopIssues } from '../lib/permissions'
import { clearIssueDraft, getIssueDraft, setIssueDraft } from '../lib/issueDraftStore'
import { invalidateProjectCache } from '../lib/cache'

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const priorities: {
  value: IssuePriority
  label: string
  icon: typeof ChevronsUp
  iconClass: string
  checkedClass: string
}[] = [
  {
    value: 'CRITICAL',
    label: 'Critical',
    icon: ChevronsUp,
    iconClass: 'text-rose-600',
    checkedClass: 'border-rose-600 bg-rose-50 text-rose-900 ring-2 ring-rose-600/20 font-semibold',
  },
  {
    value: 'HIGH',
    label: 'High',
    icon: ChevronUp,
    iconClass: 'text-amber-600',
    checkedClass: 'border-amber-600 bg-amber-50 text-amber-900 ring-2 ring-amber-600/20 font-semibold',
  },
  {
    value: 'MEDIUM',
    label: 'Medium',
    icon: Equal,
    iconClass: 'text-slate-600',
    checkedClass: 'border-primary bg-primary-fixed/30 text-primary ring-2 ring-primary/20 font-semibold',
  },
  {
    value: 'LOW',
    label: 'Low',
    icon: ChevronDown,
    iconClass: 'text-slate-600',
    checkedClass: 'border-slate-500 bg-slate-100 text-slate-900 font-semibold',
  },
]

const inputClass =
  'w-full rounded-md border border-outline-variant bg-surface-container-lowest px-sm py-xs text-body-md text-on-surface outline-none placeholder:text-on-surface-variant/75 focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all'

type Member = { user_id: string; role: ProjectRole; full_name: string | null }

function CreateIssue() {
  const { user } = useAuth()
  const { currentProject, canReportIssues } = useProject()
  if (!currentProject || !user || !canReportIssues) return <Navigate to="/issues" replace />
  // A project/account change remounts all form state, including file inputs.
  return <IssueForm key={`${user.id}:${currentProject.id}`} project={currentProject} />
}

function IssueForm({ project: currentProject }: { project: Project }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { canReportIssues } = useProject()

  const draft = getIssueDraft(currentProject.id)
  const [deadlines, setDeadlines] = useLocalDeadlineInput(draft)

  const [members, setMembers] = useState<Member[]>([])
  const [title, setTitle] = useState(draft.title ?? '')
  const [description, setDescription] = useState(draft.description ?? '')
  const [steps, setSteps] = useState(draft.steps ?? '')
  const [expected, setExpected] = useState(draft.expected ?? '')
  const [actual, setActual] = useState(draft.actual ?? '')
  const [priority, setPriority] = useState<IssuePriority>(draft.priority ?? 'HIGH')
  const [assigneeId, setAssigneeId] = useState(draft.assigneeId ?? '')
  const [device, setDevice] = useState(draft.device ?? '')
  const [browser, setBrowser] = useState(draft.browser ?? '')
  const [appVersion, setAppVersion] = useState(draft.appVersion ?? '')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [pendingFiles, setPendingFiles] = useState<File[]>(() => [...(draft.pendingFiles ?? [])])
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [discarding, setDiscarding] = useState(false)
  const active = useRef(true)
  const hasContent = Boolean(title || description || steps || expected || actual || assigneeId
    || device || browser || appVersion || priority !== 'HIGH' || pendingFiles.length
    || deadlines.resolve_by || deadlines.start_by || deadlines.ready_for_qa_by || deadlines.qa_decision_by)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useEffect(() => {
    if (!hasContent) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasContent])

  useEffect(() => {
    if (!canReportIssues) return
    setIssueDraft(currentProject.id, {
      ...deadlines,
      title,
      description,
      steps,
      expected,
      actual,
      priority,
      assigneeId,
      device,
      browser,
      appVersion,
      pendingFiles,
    })
  }, [currentProject.id, title, description, steps, expected, actual, priority, assigneeId, device, browser, appVersion, deadlines, pendingFiles, canReportIssues])

  useEffect(() => {
    if (!currentProject || !canReportIssues) return
    let active = true
    const loadMembers = () => { void supabase
      .from('project_members')
      .select('user_id, role, profiles(full_name)')
      .eq('project_id', currentProject.id)
      .then(({ data }) => {
        if (!active) return
        setMembers(
          (data ?? []).map((m) => ({
            user_id: m.user_id,
            role: m.role,
            full_name: (m as unknown as { profiles: { full_name: string | null } }).profiles
              ?.full_name,
          })),
        )
      }) }
    loadMembers()
    const channel = supabase.channel(`issue-assignees:${currentProject.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'project_members', filter: `project_id=eq.${currentProject.id}` }, loadMembers)
      .subscribe((status) => { if (status === 'SUBSCRIBED') loadMembers() })
    window.addEventListener('focus', loadMembers)
    return () => {
      active = false
      void supabase.removeChannel(channel)
      window.removeEventListener('focus', loadMembers)
    }
  }, [currentProject, canReportIssues])

  const addFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return
    const incoming = Array.from(fileList)
    const oversized = incoming.some((f) => f.size > MAX_UPLOAD_BYTES)
    setAttachmentError(oversized ? 'Some files exceed the 50MB limit and were skipped.' : null)
    setPendingFiles((prev) => [...prev, ...incoming.filter((f) => f.size <= MAX_UPLOAD_BYTES)])
  }

  const handleFilesSelected = (e: ChangeEvent<HTMLInputElement>) => {
    addFiles(e.target.files)
    e.target.value = ''
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    addFiles(e.dataTransfer.files)
  }

  const removePendingFile = (index: number) => {
    setPendingFiles((prev) => prev.filter((_, i) => i !== index))
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!currentProject || !user || !canReportIssues) return
    if (assigneeId && !members.some((member) => member.user_id === assigneeId && canDevelopIssues(member.role))) {
      setError('Choose a developer or owner from this project, or leave the issue unassigned.'); return
    }

    const deadlineError = validateDeadlines(deadlines)
    if (deadlineError) { setError(deadlineError); return }
    setSubmitting(true)
    setError(null)
    const submittedDraft = getIssueDraft(currentProject.id)

    const { data, error: insertError } = await supabase
      .from('issues')
      .insert({
        ...deadlinePayload(deadlines),
        deadline_timezone: deadlines.entry_timezone,
        project_id: currentProject.id,
        title,
        description: description || null,
        steps_to_reproduce: steps || null,
        expected_result: expected || null,
        actual_result: actual || null,
        environment_device: device || null,
        environment_browser: browser || null,
        environment_app_version: appVersion || null,
        priority,
        assignee_id: assigneeId || null,
      })
      .select('id')
      .single()

    if (insertError) {
      if (active.current) { setError(insertError.message); setSubmitting(false) }
      return
    }

    const failedAttachments = await uploadFiles(pendingFiles, (file) =>
      saveIssueAttachment(file, currentProject.id, data.id, user.id))

    clearIssueDraft(currentProject.id, submittedDraft)
    invalidateProjectCache(currentProject.id)
    if (active.current) navigate(`/issues/${data.id}`, { state: { failedAttachments } })
  }

  const handleCancel = () => {
    if (hasContent) { setDiscarding(true); return }
    navigate('/issues')
  }

  if (!canReportIssues) return <Navigate to="/issues" replace />

  return (
    <div className="flex min-h-screen bg-surface" inert={submitting}>
      <Sidebar />

      <div className="flex flex-1 flex-col min-w-0">
        <TopBar />

        <main className="mx-auto w-full max-w-[1200px] flex-1 px-md py-md lg:px-lg lg:py-lg">
          {/* Header Strip */}
          <div className="mb-md flex flex-col gap-sm sm:flex-row sm:items-end sm:justify-between border-b border-outline-variant pb-md">
            <div className="min-w-0 flex-1">
              <div className="mb-xs flex items-center gap-xs text-body-md text-on-surface-variant">
                <Link to="/issues" className="font-medium hover:text-primary transition-colors">
                  Issues
                </Link>
                <ChevronRight size={14} className="text-on-surface-variant" />
                <span className="font-medium text-on-surface">New issue</span>
              </div>
              <h1 className="text-headline-lg xl:text-headline-xl font-bold tracking-tight text-on-surface">
                Report issue
              </h1>
            </div>

            <div className="flex shrink-0 items-center gap-xs">
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-md border border-outline-variant bg-surface-container-lowest px-md text-body-md font-medium text-on-surface hover:bg-surface-container transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="issue-form"
                disabled={submitting}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-xs whitespace-nowrap rounded-md bg-primary px-md text-body-md font-semibold text-on-primary hover:bg-primary-container transition-colors disabled:opacity-60"
              >
                <Save size={15} />
                <span>{submitting ? 'Saving…' : 'Save issue'}</span>
              </button>
            </div>
          </div>

          <p className="mb-md text-label-md text-on-surface-variant" role="status">
            Draft for <strong className="font-semibold text-on-surface">{currentProject.name}</strong>. Unsaved text and files stay with this project during this tab session.
          </p>
          {error && (
            <div role="alert" className="mb-md rounded-md border border-error/30 bg-error-container px-md py-sm text-body-md font-medium text-on-error-container">
              {error}
            </div>
          )}

          <form id="issue-form" onSubmit={handleSubmit} className="grid grid-cols-1 gap-md lg:grid-cols-12">
            {/* Left Column: Summary, Reproduction, Schedule & Attachments (lg:col-span-8) */}
            <div className="flex flex-col gap-md lg:col-span-8">
              {/* 1. Issue Summary */}
              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest">
                <div className="border-b border-outline-variant px-md py-sm text-body-md font-semibold text-on-surface">
                  Issue summary
                </div>
                <div className="flex flex-col gap-md p-md">
                  <div>
                    <label htmlFor="title" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Title <span className="text-error">*</span>
                    </label>
                    <input
                      id="title"
                      type="text"
                      required
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g., Checkbox state does not persist on project settings reload"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label htmlFor="description" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Description
                    </label>
                    <textarea
                      id="description"
                      rows={4}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Provide context, affected user impact, or related notes..."
                      className={`${inputClass} leading-relaxed`}
                    />
                  </div>
                </div>
              </div>

              {/* 2. Reproduction */}
              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest">
                <div className="border-b border-outline-variant px-md py-sm text-body-md font-semibold text-on-surface">
                  Reproduction
                </div>
                <div className="flex flex-col gap-md p-md">
                  <div>
                    <label htmlFor="steps" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Steps to reproduce
                    </label>
                    <textarea
                      id="steps"
                      rows={4}
                      value={steps}
                      onChange={(e) => setSteps(e.target.value)}
                      placeholder={'1. Navigate to Project Settings\n2. Toggle "Public Join Code"\n3. Reload the browser\n4. Observe switch state'}
                      className={`${inputClass} leading-relaxed`}
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-md md:grid-cols-2">
                    <div>
                      <label htmlFor="expected" className="mb-xs flex items-center gap-xs text-label-md font-semibold text-emerald-800">
                        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-600" />
                        <span>Expected outcome</span>
                      </label>
                      <textarea
                        id="expected"
                        rows={3}
                        value={expected}
                        onChange={(e) => setExpected(e.target.value)}
                        placeholder="State should remain enabled after reload..."
                        className={`${inputClass} leading-relaxed`}
                      />
                    </div>
                    <div>
                      <label htmlFor="actual" className="mb-xs flex items-center gap-xs text-label-md font-semibold text-rose-800">
                        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-rose-600" />
                        <span>Actual failure</span>
                      </label>
                      <textarea
                        id="actual"
                        rows={3}
                        value={actual}
                        onChange={(e) => setActual(e.target.value)}
                        placeholder="Switch resets to disabled state without error message..."
                        className={`${inputClass} leading-relaxed`}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* 3. Schedule & Deadlines */}
              <DeadlineFields prefix="create" value={deadlines} onChange={setDeadlines} timezone={deadlines.entry_timezone} disabled={submitting} />

              {/* 4. Evidence & Attachments */}
              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest">
                <div className="border-b border-outline-variant px-md py-sm text-body-md font-semibold text-on-surface">
                  Evidence &amp; attachments
                </div>
                <div className="flex flex-col gap-md p-md">
                  <div
                    onClick={() => fileInputRef.current?.click()}
                    onDrop={handleDrop}
                    onDragOver={(e) => e.preventDefault()}
                    className="cursor-pointer rounded-md border-2 border-dashed border-outline-variant p-lg text-center transition-colors hover:border-primary/40 hover:bg-surface-container-low"
                  >
                    <UploadCloud className="mx-auto mb-xs text-on-surface-variant" size={28} />
                    <p className="mb-xs text-body-md font-semibold text-on-surface">
                      Drop screenshots, logs, or recordings
                    </p>
                    <p className="text-label-md text-on-surface-variant">
                      Images, MP4, WebM, or text traces up to 50 MB
                    </p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={handleFilesSelected}
                    />
                  </div>

                  {attachmentError && (
                    <p className="text-body-md text-error">{attachmentError}</p>
                  )}

                  {pendingFiles.length > 0 && (
                    <div className="flex flex-col gap-xs">
                      {pendingFiles.map((file, i) => (
                        <div
                          key={`${file.name}-${i}`}
                          className="flex items-center gap-sm rounded-md border border-outline-variant p-sm bg-surface-container-low"
                        >
                          <FileText className="shrink-0 text-primary" size={18} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-body-md font-medium text-on-surface">
                              {file.name}
                            </p>
                            <span className="font-mono text-code-xs text-on-surface-variant">
                              {formatBytes(file.size)}
                            </span>
                          </div>
                          <button
                            type="button"
                            title="Remove file"
                            aria-label="Remove file"
                            onClick={() => removePendingFile(i)}
                            className="shrink-0 rounded p-xs text-on-surface-variant hover:bg-error-container hover:text-on-error-container transition-colors"
                          >
                            <X size={16} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Right Column: Details & Environment (lg:col-span-4) */}
            <div className="flex flex-col gap-md lg:col-span-4">
              {/* Details */}
              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest">
                <div className="border-b border-outline-variant px-md py-sm text-body-md font-semibold text-on-surface">
                  Details
                </div>
                <div className="flex flex-col gap-md p-md">
                  <div>
                    <span className="mb-xs block text-label-md font-semibold text-on-surface">
                      Priority
                    </span>
                    <div className="grid grid-cols-2 gap-xs">
                      {priorities.map(({ value, label, icon: Icon, iconClass, checkedClass }) => {
                        const isSelected = priority === value
                        return (
                          <button
                            key={value}
                            type="button"
                            onClick={() => setPriority(value)}
                            className={`flex items-center justify-center gap-xs rounded-md border p-sm text-body-md transition-colors ${
                              isSelected
                                ? checkedClass
                                : 'border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container-low'
                            }`}
                          >
                            <Icon className={iconClass} size={16} />
                            <span>{label}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="assignee" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Assignee
                    </label>
                    <select
                      id="assignee"
                      value={assigneeId}
                      onChange={(e) => setAssigneeId(e.target.value)}
                      className={inputClass}
                    >
                      <option value="">Unassigned</option>
                      {members.filter((m) => canDevelopIssues(m.role)).map((m) => (
                        <option key={m.user_id} value={m.user_id}>
                          {m.full_name ?? 'Unnamed'} ({m.role === 'OWNER' ? 'Owner' : 'Developer'})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <span className="mb-xs block text-label-md font-semibold text-on-surface">
                      Project
                    </span>
                    <div className="rounded-md border border-outline-variant bg-surface-container-low px-sm py-xs flex items-center justify-between gap-sm">
                      <span className="min-w-0 truncate text-body-md font-medium text-on-surface" title={currentProject?.name}>
                        {currentProject?.name}
                      </span>
                      <span className="shrink-0 font-mono text-code-xs font-semibold text-primary">
                        [{currentProject?.key}]
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Environment */}
              <div className="rounded-lg border border-outline-variant bg-surface-container-lowest">
                <div className="border-b border-outline-variant px-md py-sm text-body-md font-semibold text-on-surface">
                  Environment <span className="font-normal text-on-surface-variant">(optional)</span>
                </div>
                <div className="flex flex-col gap-md p-md">
                  <div>
                    <label htmlFor="device" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Device / OS
                    </label>
                    <input
                      id="device"
                      type="text"
                      value={device}
                      onChange={(e) => setDevice(e.target.value)}
                      placeholder="e.g. Windows 11 / MacBook Pro"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label htmlFor="browser" className="mb-xs block text-label-md font-semibold text-on-surface">
                      Browser
                    </label>
                    <input
                      id="browser"
                      type="text"
                      value={browser}
                      onChange={(e) => setBrowser(e.target.value)}
                      placeholder="e.g. Chrome 124"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label htmlFor="app_version" className="mb-xs block text-label-md font-semibold text-on-surface">
                      App version
                    </label>
                    <input
                      id="app_version"
                      type="text"
                      value={appVersion}
                      onChange={(e) => setAppVersion(e.target.value)}
                      placeholder="e.g. v2.8.0"
                      className={`${inputClass} font-mono text-code-sm`}
                    />
                  </div>
                </div>
              </div>
            </div>
          </form>
        </main>
      </div>
      <ConfirmModal open={discarding} onClose={() => setDiscarding(false)}
        title="Discard this project’s draft?" description="This removes the unfinished report and selected files for this project. Drafts in other projects are kept."
        confirmLabel="Discard draft" variant="warning" onConfirm={() => {
          // Leave local state alone until unmount; changing it here can autosave
          // the discarded report again while router navigation is pending.
          clearIssueDraft(currentProject.id)
          navigate('/issues')
        }} />
    </div>
  )
}

export default CreateIssue
