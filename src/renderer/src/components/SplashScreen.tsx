import { motion } from 'framer-motion'
import type { RLMStatusInfo } from '@shared/types'
import { MiraLogo } from './MiraLogo'

const STATUS_LABELS: Record<string, string> = {
  'not-started': 'Initializing…',
  starting: 'Starting Python bridge…',
  ready: 'Ready',
  error: 'Failed to start',
}

interface SplashScreenProps {
  status: RLMStatusInfo
}

export function SplashScreen({ status }: SplashScreenProps) {
  const label = STATUS_LABELS[status.status] ?? 'Loading…'
  const hasError = status.status === 'error'

  return (
    <motion.div
      key="splash"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.4, ease: 'easeInOut' } }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-surface-base"
    >
      {/* Logo mark */}
      <motion.div
        initial={{ opacity: 0, scale: 0.8 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
        className="mb-6"
      >
        <MiraLogo size="lg" />
      </motion.div>

      {/* App name */}
      <motion.h1
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2, duration: 0.4 }}
        className="text-2xl font-semibold text-text-primary mb-1"
      >
        MIRA
      </motion.h1>
      <motion.p
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.3, duration: 0.4 }}
        className="text-sm text-text-muted mb-8"
      >
        Multi-step Intelligent Reasoning Agent
      </motion.p>

      {/* Status row */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.5, duration: 0.3 }}
        className="flex flex-col items-center gap-2"
      >
        {!hasError && (
          <div className="flex gap-1.5">
            {[0, 1, 2].map((i) => (
              <motion.span
                key={i}
                className="w-1.5 h-1.5 rounded-full bg-accent"
                animate={{ opacity: [0.3, 1, 0.3], scale: [0.8, 1.1, 0.8] }}
                transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }}
              />
            ))}
          </div>
        )}
        <p className={`text-sm ${hasError ? 'text-accent-red' : 'text-text-muted'}`}>{label}</p>
        {hasError && status.error && (
          <p className="text-xs text-accent-red/80 max-w-xs text-center mt-1">{status.error}</p>
        )}
      </motion.div>
    </motion.div>
  )
}
