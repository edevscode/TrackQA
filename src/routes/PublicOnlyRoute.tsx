import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { safeRedirect } from '../lib/safeRedirect'

function PublicOnlyRoute() {
  const { session, loading } = useAuth()
  const location = useLocation()

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface text-body-lg text-on-surface-variant">
        Loading…
      </div>
    )
  }

  if (session) {
    const redirect = safeRedirect(new URLSearchParams(location.search).get('redirect'))
    return <Navigate to={redirect} replace />
  }

  return <Outlet />
}

export default PublicOnlyRoute
