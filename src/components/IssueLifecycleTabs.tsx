import { lifecycleLabels, type IssueLifecycle } from '../lib/issueWork'

export default function IssueLifecycleTabs({
  value,
  onChange,
  counts,
}: {
  value: IssueLifecycle
  onChange: (value: IssueLifecycle) => void
  counts?: Partial<Record<IssueLifecycle, number>>
}) {
  return (
    <nav aria-label="Issue lifecycle" className="flex flex-wrap gap-md">
      {(Object.keys(lifecycleLabels) as IssueLifecycle[]).map((scope) => {
        const count = counts?.[scope]
        const active = value === scope
        return (
          <button
            key={scope}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(scope)}
            className={`inline-flex items-center gap-xs border-b-2 px-xs py-sm text-body-md font-semibold transition-colors focus-visible:outline-2 ${
              active
                ? 'border-primary text-primary'
                : 'border-transparent text-on-surface-variant hover:text-on-surface'
            }`}
          >
            <span>{lifecycleLabels[scope]}</span>
            {typeof count === 'number' && (
              <span
                className={`rounded-full px-1.5 py-0.2 font-mono text-code-xs font-semibold ${
                  active
                    ? scope === 'completed'
                      ? 'bg-emerald-500/15 text-emerald-800'
                      : 'bg-primary-fixed text-on-primary-fixed'
                    : 'bg-surface-container text-on-surface-variant'
                }`}
              >
                {count}
              </span>
            )}
          </button>
        )
      })}
    </nav>
  )
}
