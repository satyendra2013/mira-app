import { motion, AnimatePresence } from 'framer-motion'
import {
  X,
  Cpu,
  KeyRound,
  Coins,
  SlidersHorizontal,
  Trash2,
  Network,
  FlaskConical,
  Activity,
  BarChart3,
} from 'lucide-react'
import { MiraLogo } from '../MiraLogo'
import { useSettingsStore } from '../../store/settingsStore'
import { EngineSettings } from './EngineSettings'
import { AwsCredentials } from './AwsCredentials'
import { ApiTokens } from './ApiTokens'
import { AppPreferences } from './AppPreferences'
import { ResetData } from './ResetData'
import { McpSettings } from './McpSettings'
import { EvalSettings } from './EvalSettings'
import { ObservabilitySettings } from './ObservabilitySettings'
import { BoardSettings } from './BoardSettings'

const TABS = [
  {
    id: 'engine' as const,
    label: 'Engine',
    description: 'Choose and configure reasoning engines and models',
    icon: <Cpu size={16} strokeWidth={1.75} />,
  },
  {
    id: 'aws' as const,
    label: 'Bedrock / AWS',
    description: 'AWS credentials for Bedrock models',
    icon: <KeyRound size={16} strokeWidth={1.75} />,
  },
  {
    id: 'tokens' as const,
    label: 'API tokens',
    description: 'Provider API keys, stored in the OS keychain',
    icon: <Coins size={16} strokeWidth={1.75} />,
  },
  {
    id: 'mcp' as const,
    label: 'MCP servers',
    description: 'Model Context Protocol tool integrations',
    icon: <Network size={16} strokeWidth={1.75} />,
  },
  {
    id: 'preferences' as const,
    label: 'Preferences',
    description: 'Appearance and behaviour',
    icon: <SlidersHorizontal size={16} strokeWidth={1.75} />,
  },
  {
    id: 'evals' as const,
    label: 'Evals',
    description: 'Evaluation retention and privacy',
    icon: <FlaskConical size={16} strokeWidth={1.75} />,
  },
  {
    id: 'boards' as const,
    label: 'Boards',
    description: 'Board data privacy and caching',
    icon: <BarChart3 size={16} strokeWidth={1.75} />,
  },
  {
    id: 'observability' as const,
    label: 'Observability',
    description: 'Structured run logs and tracing',
    icon: <Activity size={16} strokeWidth={1.75} />,
  },
  {
    id: 'reset' as const,
    label: 'Reset data',
    description: 'Clear local history and data',
    icon: <Trash2 size={16} strokeWidth={1.75} />,
  },
]

export function SettingsModal() {
  const { settingsTab, setSettingsTab, setSettingsOpen } = useSettingsStore()

  return (
    <motion.div
      key="settings-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) setSettingsOpen(false)
      }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        initial={{ opacity: 0, scale: 0.98, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: 8 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="relative flex w-[900px] max-w-[calc(100vw-48px)] h-[640px] max-h-[86vh] rounded-xl bg-surface-raised border border-border-default shadow-dialog overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sidebar nav */}
        <div className="w-56 shrink-0 border-r border-border-subtle flex flex-col bg-surface-base">
          <div className="flex items-center gap-2.5 px-4 h-14 shrink-0">
            <MiraLogo size="xs" />
            <h2 className="text-md font-semibold text-text-primary">Settings</h2>
          </div>
          <nav className="flex-1 flex flex-col gap-0.5 px-2 pb-3 overflow-y-auto">
            {TABS.map((tab) => {
              const isReset = tab.id === 'reset'
              const isActive = settingsTab === tab.id
              return (
                <button
                  key={tab.id}
                  onClick={() => setSettingsTab(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md text-sm text-left transition-colors duration-fast ${
                    isReset ? 'mt-auto' : ''
                  } ${
                    isActive
                      ? isReset
                        ? 'bg-accent-red/10 text-accent-red'
                        : 'bg-surface-active text-text-primary font-medium'
                      : isReset
                        ? 'text-accent-red/80 hover:bg-accent-red/10 hover:text-accent-red'
                        : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                  }`}
                >
                  <span
                    className={`shrink-0 ${
                      isReset ? '' : isActive ? 'text-text-primary' : 'text-text-muted'
                    }`}
                  >
                    {tab.icon}
                  </span>
                  <span className="truncate">{tab.label}</span>
                </button>
              )
            })}
          </nav>
        </div>

        {/* Content */}
        <div className="relative flex-1 min-w-0 flex flex-col">
          <button
            onClick={() => setSettingsOpen(false)}
            className="absolute top-3 right-3 z-10 flex items-center justify-center w-8 h-8 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
            title="Close (Esc)"
            aria-label="Close settings"
          >
            <X size={16} />
          </button>
          <div className="flex-1 overflow-y-auto custom-scrollbar">
            <AnimatePresence mode="wait">
              <motion.div
                key={settingsTab}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.12 }}
                className="px-8 pt-7 pb-8 max-w-[720px]"
              >
                {settingsTab === 'engine' && <EngineSettings />}
                {settingsTab === 'aws' && <AwsCredentials />}
                {settingsTab === 'tokens' && <ApiTokens />}
                {settingsTab === 'mcp' && <McpSettings />}
                {settingsTab === 'preferences' && <AppPreferences />}
                {settingsTab === 'evals' && <EvalSettings />}
                {settingsTab === 'boards' && <BoardSettings />}
                {settingsTab === 'observability' && <ObservabilitySettings />}
                {settingsTab === 'reset' && <ResetData />}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </motion.div>
    </motion.div>
  )
}
