import { clsx } from 'clsx'
import {
  MessageSquare,
  Wand2,
  GitBranch,
  Zap,
  Settings,
  FlaskConical,
  BarChart3,
  PieChart,
} from 'lucide-react'
import { useActivityStore } from '../store/activityStore'
import { Tooltip } from './ui/Tooltip'

const ICON = { size: 18, strokeWidth: 1.75 }

export type AppView = 'chat' | 'skills' | 'workflows' | 'boards' | 'activity' | 'evals' | 'usage'

interface ActivityBarProps {
  activeView: AppView
  onViewChange: (view: AppView) => void
  onSettingsClick: () => void
}

interface NavItem {
  view: AppView
  icon: React.ReactNode
  label: string
  shortcut: string
}

const NAV_ITEMS: NavItem[] = [
  {
    view: 'chat',
    icon: <MessageSquare {...ICON} />,
    label: 'Chat',
    shortcut: '⌘1',
  },
  {
    view: 'skills',
    icon: <Wand2 {...ICON} />,
    label: 'Skills',
    shortcut: '⌘2',
  },
  {
    view: 'workflows',
    icon: <GitBranch {...ICON} />,
    label: 'Workflows',
    shortcut: '⌘3',
  },
  {
    view: 'boards',
    icon: <BarChart3 {...ICON} />,
    label: 'Boards',
    shortcut: '⌘4',
  },
  {
    view: 'activity',
    icon: <Zap {...ICON} />,
    label: 'Activity',
    shortcut: '⌘5',
  },
  {
    view: 'evals',
    icon: <FlaskConical {...ICON} />,
    label: 'Evals',
    shortcut: '⌘6',
  },
  {
    view: 'usage',
    icon: <PieChart {...ICON} />,
    label: 'Usage',
    shortcut: '⌘7',
  },
]

export function ActivityBar({
  activeView,
  onViewChange,
  onSettingsClick,
}: Readonly<ActivityBarProps>): JSX.Element {
  const runningCount = useActivityStore(
    (s) => s.entries.filter((e) => e.status === 'running').length
  )

  return (
    <nav
      aria-label="Primary"
      className="flex flex-col items-center w-[52px] shrink-0 bg-surface-base border-r border-border-subtle pt-2 pb-2 select-none"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      {/* Navigation items */}
      <div className="flex flex-col items-center gap-1 flex-1">
        {NAV_ITEMS.map(({ view, icon, label, shortcut }) => {
          const isActive = activeView === view
          const isActivity = view === 'activity'
          return (
            <Tooltip key={view} content={label} shortcut={shortcut} side="right">
              <button
                aria-label={label}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onViewChange(view)}
                className={clsx(
                  'relative flex items-center justify-center w-9 h-9 rounded-lg transition-colors duration-fast',
                  isActive
                    ? 'bg-surface-active text-text-primary'
                    : 'text-text-muted hover:bg-surface-hover hover:text-text-primary'
                )}
              >
                {isActive && (
                  <span className="absolute -left-[8px] top-2 bottom-2 w-[2px] rounded-full bg-accent" />
                )}
                {icon}
                {/* Running badge on Activity icon */}
                {isActivity && runningCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 flex items-center justify-center rounded-full bg-accent text-2xs font-semibold text-accent-fg leading-none px-1 ring-2 ring-surface-base tabular-nums">
                    {runningCount}
                  </span>
                )}
              </button>
            </Tooltip>
          )
        })}
      </div>

      {/* Settings at bottom */}
      <Tooltip content="Settings" shortcut="⌘," side="right">
        <button
          aria-label="Settings"
          onClick={onSettingsClick}
          className="flex items-center justify-center w-9 h-9 rounded-lg text-text-muted hover:bg-surface-hover hover:text-text-primary transition-colors duration-fast"
        >
          <Settings size={18} strokeWidth={1.75} />
        </button>
      </Tooltip>
    </nav>
  )
}
