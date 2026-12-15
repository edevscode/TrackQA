import { useEffect } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { clearPendingAuthRedirect, peekPendingAuthRedirect } from '../lib/safeRedirect'

function ProtectedRoute() {
  const { session, loading } = useAuth()
  const location = useLocation()
  const currentTarget = `${location.pathname}${location.search}${location.hash}`
  const pendingRedirect = session ? peekPendingAuthRedirect() : null
  const shouldApplyPendingRedirect = Boolean(pendingRedirect && pendingRedirect !== currentTarget)

  useEffect(() => {
    if (session && pendingRedirect && pendingRedirect === currentTarget) {
      clearPendingAuthRedirect()
    }
  }, [session, pendingRedirect, currentTarget])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface text-body-lg text-on-surface-variant">
        Loading…
      </div>
    )
  }

  if (!session) {
    const target = location.pathname + location.search
    return <Navigate to={`/login?redirect=${encodeURIComponent(target)}`} replace />
  }

  if (shouldApplyPendingRedirect && pendingRedirect) {
    return <Navigate to={pendingRedirect} replace />
  }

  return <Outlet />
}

export default ProtectedRoute
