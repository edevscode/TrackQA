export interface ProjectSwitchDestination {
  /** Route to navigate to after switching projects (always the project Dashboard starting point). */
  targetPath: '/dashboard'
  /** True when switching navigates away from the current view to /dashboard. */
  leavesCurrentView: boolean
  /** Short user-facing explanation shown inside the confirmation modal. */
  transitionHint: string
}

/**
 * Resolves the destination and confirmation hint when switching projects.
 * Always lands on `/dashboard` as a clean starting point for the target project
 * so users never stay stuck on a previous project's issue, settings, or role-gated page.
 */
export function resolveProjectSwitchDestination(
  pathname: string,
  targetProjectName: string,
  targetProjectKey: string,
): ProjectSwitchDestination {
  const normalized = pathname.replace(/\/+$/, '') || '/'
  const label = `[${targetProjectKey}] ${targetProjectName}`

  if (normalized === '/dashboard') {
    return {
      targetPath: '/dashboard',
      leavesCurrentView: false,
      transitionHint: `Dashboard metrics and activity will switch to ${label}.`,
    }
  }

  if (normalized === '/issues/new') {
    return {
      targetPath: '/dashboard',
      leavesCurrentView: true,
      transitionHint: `Your current form draft stays saved if you switch back. You will open ${label}'s dashboard.`,
    }
  }

  if (normalized.startsWith('/issues/')) {
    return {
      targetPath: '/dashboard',
      leavesCurrentView: true,
      transitionHint: `You will leave this issue and open ${label}'s dashboard.`,
    }
  }

  return {
    targetPath: '/dashboard',
    leavesCurrentView: true,
    transitionHint: `You will open ${label}'s dashboard.`,
  }
}
