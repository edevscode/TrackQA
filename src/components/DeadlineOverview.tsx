import { AlertTriangle, CalendarClock, ClockAlert } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { ProjectDashboardStats } from '../lib/database.types'

type Stats = Pick<ProjectDashboardStats, 'overdue_issues' | 'missed_target_issues' | 'due_soon_issues'>

export default function DeadlineOverview({ stats }: { stats: Stats | null }) {
  const cards = [
    {
      label: 'Due soon',
      hint: 'In next 7 days',
      count: stats?.due_soon_issues ?? 0,
      filter: 'upcoming',
      icon: CalendarClock,
      activeBox: 'border-primary/35 bg-primary-fixed/30 hover:border-primary',
      activeCount: 'text-primary',
      activeLabel: 'text-on-primary-fixed',
    },
    {
      label: 'Missed stage targets',
      hint: 'Late milestone',
      count: stats?.missed_target_issues ?? 0,
      filter: 'missed',
      icon: AlertTriangle,
      activeBox: 'border-amber-600/35 bg-amber-500/10 hover:border-amber-600',
      activeCount: 'text-amber-800',
      activeLabel: 'text-amber-900',
    },
    {
      label: 'Resolution overdue',
      hint: 'Past final deadline',
      count: stats?.overdue_issues ?? 0,
      filter: 'overdue',
      icon: ClockAlert,
      activeBox: 'border-rose-600/40 bg-rose-500/10 hover:border-rose-600',
      activeCount: 'text-rose-800',
      activeLabel: 'text-rose-900',
    },
  ]

  return (
    <section aria-label="Deadline overview" className="mb-lg grid gap-sm sm:grid-cols-3">
      {cards.map((card) => {
        const Icon = card.icon
        const hasAttention = card.count > 0
        return (
          <Link
            key={card.filter}
            to={`/issues?deadline=${card.filter}`}
            className={`flex items-center justify-between gap-sm rounded-lg border px-md py-sm transition-colors focus-visible:outline-2 ${
              hasAttention
                ? card.activeBox
                : 'border-outline-variant bg-surface-container-low hover:border-outline hover:bg-surface-container-lowest'
            }`}
          >
            <div className="min-w-0">
              <span
                className={`inline-flex items-center gap-1.5 text-body-md font-semibold ${
                  hasAttention ? card.activeLabel : 'text-on-surface'
                }`}
              >
                <Icon size={15} className="shrink-0" />
                <span className="truncate">{card.label}</span>
              </span>
              <span className="mt-0.5 block text-label-md text-on-surface-variant">
                {hasAttention ? card.hint : `${card.hint} · On track`}
              </span>
            </div>
            <strong
              className={`shrink-0 font-mono text-headline-lg font-bold ${
                hasAttention ? card.activeCount : 'text-on-surface-variant'
              }`}
            >
              {card.count}
            </strong>
          </Link>
        )
      })}
    </section>
  )
}
