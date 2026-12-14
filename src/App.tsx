import { Suspense, lazy } from 'react'
import { Route, Routes, useParams } from 'react-router-dom'
import ProtectedRoute from './routes/ProtectedRoute'
import PublicOnlyRoute from './routes/PublicOnlyRoute'
import RequireProject from './routes/RequireProject'

const Login = lazy(() => import('./pages/Login'))
const SignUp = lazy(() => import('./pages/SignUp'))
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))
const Welcome = lazy(() => import('./pages/Welcome'))
const CreateProject = lazy(() => import('./pages/CreateProject'))
const JoinProject = lazy(() => import('./pages/JoinProject'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Issues = lazy(() => import('./pages/Issues'))
const AiFindings = lazy(() => import('./pages/AiFindings'))
const CreateIssue = lazy(() => import('./pages/CreateIssue'))
const IssueDetail = lazy(() => import('./pages/IssueDetail'))
const MyTasks = lazy(() => import('./pages/MyTasks'))
const Members = lazy(() => import('./pages/Members'))
const Notifications = lazy(() => import('./pages/Notifications'))
const ProjectSettings = lazy(() => import('./pages/ProjectSettings'))
const AccountSettings = lazy(() => import('./pages/AccountSettings'))
const ArchivedProjects = lazy(() => import('./pages/ArchivedProjects'))
const AuthorizeAgent = lazy(() => import('./pages/AuthorizeAgent'))
const Support = lazy(() => import('./pages/Support'))
const Landing = lazy(() => import('./pages/Landing'))
const NotFound = lazy(() => import('./pages/NotFound'))

function PageFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-surface text-body-lg text-on-surface-variant">
      Loading…
    </div>
  )
}

function IssueDetailRoute() {
  const { issueId } = useParams()
  return <IssueDetail key={issueId} />
}

function App() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route element={<PublicOnlyRoute />}>
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
        </Route>

        {/* Not gated by PublicOnlyRoute: Supabase's recovery link establishes a
            session automatically, which would otherwise bounce this page
            straight to /dashboard before the user can set a new password. */}
        <Route path="/reset-password" element={<ResetPassword />} />

        <Route element={<ProtectedRoute />}>
          <Route path="/welcome" element={<Welcome />} />
          <Route path="/projects/new" element={<CreateProject />} />
          <Route path="/projects/join" element={<JoinProject />} />
          <Route path="/projects/archived" element={<ArchivedProjects />} />
          <Route path="/account-settings" element={<AccountSettings />} />
          <Route path="/authorize-agent" element={<AuthorizeAgent />} />

          <Route element={<RequireProject />}>
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/issues" element={<Issues />} />
            <Route path="/ai-findings" element={<AiFindings />} />
            <Route path="/issues/new" element={<CreateIssue />} />
            <Route path="/issues/:issueId" element={<IssueDetailRoute />} />
            <Route path="/my-tasks" element={<MyTasks />} />
            <Route path="/members" element={<Members />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/project-settings" element={<ProjectSettings />} />
            <Route path="/support" element={<Support />} />
          </Route>
        </Route>

        <Route path="/" element={<Landing />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  )
}

export default App
