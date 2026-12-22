import { useState } from 'react'
import { Trash2, AlertTriangle, RotateCcw, CheckCircle2, Loader2, ShieldAlert } from 'lucide-react'
import { useChatStore } from '../../store/chatStore'
import { useDocumentStore } from '../../store/documentStore'
import { useEvalStore } from '../../store/evalStore'

type ResetStep = 'idle' | 'confirm' | 'running' | 'done'

const WHAT_GETS_DELETED = [
  'All conversation history and messages',
  'All uploaded documents and parsed content',
  'All session ↔ document associations',
  'All eval runs, results and scores',
  'All workflow execution history',
  'NAE memory (learned preferences and lessons)',
]

const WHAT_IS_PRESERVED = [
  'Engine configuration (RLM & NAE)',
  'Bedrock / AWS credentials',
  'API Tokens & env variables',
  'MCP Server settings',
  'Application preferences',
]

export function ResetData() {
  const [step, setStep] = useState<ResetStep>('idle')
  const [confirmText, setConfirmText] = useState('')
  const CONFIRM_WORD = 'RESET'

  const { setSessions, setMessages, setCurrentSession } = useChatStore()
  const { setDocuments, setSessionDocuments } = useDocumentStore()
  const { clearRunData } = useEvalStore()

  const handleReset = async () => {
    setStep('running')
    try {
      await window.api.invoke('app:reset-data')
      setSessions([])
      setMessages([])
      setCurrentSession(null)
      setDocuments([])
      setSessionDocuments([])
      clearRunData()
      setStep('done')
    } catch (e) {
      console.error('Reset failed', e)
      setStep('confirm')
    }
  }

  if (step === 'done') {
    return (
      <div className="space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-accent-green/10 flex items-center justify-center shrink-0">
            <CheckCircle2 size={16} className="text-accent-green" />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-text-primary">MIRA has been reset</h3>
            <p className="text-xs text-text-muted mt-0.5">
              All chats and documents have been permanently deleted.
            </p>
          </div>
        </div>

        <div className="flex flex-col items-center justify-center gap-5 py-10 rounded-xl border border-accent-green/20 bg-accent-green/5">
          <div className="w-16 h-16 rounded-full bg-accent-green/15 flex items-center justify-center">
            <CheckCircle2 size={32} className="text-accent-green" />
          </div>
          <div className="text-center">
            <p className="text-sm font-semibold text-text-primary">Data cleared successfully</p>
            <p className="text-xs text-text-muted mt-1.5 max-w-xs">
              Close Settings to start a fresh conversation. Your configuration and credentials are
              untouched.
            </p>
          </div>
          <button
            onClick={() => {
              setStep('idle')
              setConfirmText('')
            }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-border-default text-text-secondary hover:text-text-primary hover:bg-surface-overlay text-xs font-medium transition-colors"
          >
            <RotateCcw size={12} />
            Back to Reset Data
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-accent-red/10 flex items-center justify-center shrink-0">
          <ShieldAlert size={16} className="text-accent-red" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-text-primary">Reset Data</h3>
          <p className="text-xs text-text-muted mt-0.5">
            Permanently erase all chats and documents. Settings and credentials are preserved.
          </p>
        </div>
      </div>

      {/* Two-column detail cards */}
      <div className="grid grid-cols-2 gap-3">
        {/* What gets deleted */}
        <div className="rounded-xl border border-accent-red/25 bg-accent-red/5 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-accent-red">
            <Trash2 size={12} />
            <p className="text-2xs font-bold uppercase tracking-wide">Will be deleted</p>
          </div>
          <ul className="space-y-1.5">
            {WHAT_GETS_DELETED.map((item) => (
              <li key={item} className="flex items-start gap-2 text-2xs text-text-secondary">
                <span className="text-accent-red/60 mt-0.5 shrink-0">✕</span>
                {item}
              </li>
            ))}
          </ul>
        </div>

        {/* What is preserved */}
        <div className="rounded-xl border border-accent-green/20 bg-accent-green/5 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-accent-green">
            <CheckCircle2 size={12} />
            <p className="text-2xs font-bold uppercase tracking-wide">Preserved</p>
          </div>
          <ul className="space-y-1.5">
            {WHAT_IS_PRESERVED.map((item) => (
              <li key={item} className="flex items-start gap-2 text-2xs text-text-secondary">
                <span className="text-accent-green/60 mt-0.5 shrink-0">✓</span>
                {item}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Warning banner */}
      <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-accent-red/8 border border-accent-red/20">
        <AlertTriangle size={14} className="text-accent-red shrink-0" />
        <p className="text-xs text-accent-red font-medium">
          This action is <span className="font-bold">irreversible</span>. Deleted data cannot be
          recovered.
        </p>
      </div>

      {step === 'idle' && (
        <button
          onClick={() => setStep('confirm')}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-accent-red/10 hover:bg-accent-red/20 border border-accent-red/30 text-accent-red text-xs font-semibold transition-colors"
        >
          <Trash2 size={13} />
          Reset all data…
        </button>
      )}

      {(step === 'confirm' || step === 'running') && (
        <div className="space-y-4 rounded-xl border border-accent-red/30 bg-surface-base p-4">
          <p className="text-xs font-semibold text-text-primary">Confirm deletion</p>
          <div className="space-y-2">
            <label className="text-xs text-text-secondary">
              Type{' '}
              <span className="font-mono font-bold text-accent-red px-1.5 py-0.5 rounded bg-accent-red/10 border border-accent-red/20">
                {CONFIRM_WORD}
              </span>{' '}
              to unlock:
            </label>
            <input
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value.toUpperCase())}
              placeholder={CONFIRM_WORD}
              disabled={step === 'running'}
              className="w-full px-3 py-2 rounded-lg border border-border-default bg-surface-sunken text-text-primary placeholder:text-text-muted text-sm font-mono focus:outline-none focus:ring-1 focus:ring-accent-red focus:border-accent-red transition disabled:opacity-50"
            />
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleReset}
              disabled={confirmText !== CONFIRM_WORD || step === 'running'}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-accent-red hover:bg-accent-red/90 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold transition-all shadow-sm shadow-accent-red/30"
            >
              {step === 'running' ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Trash2 size={13} />
              )}
              {step === 'running' ? 'Resetting…' : 'Reset MIRA'}
            </button>
            {step !== 'running' && (
              <button
                onClick={() => {
                  setStep('idle')
                  setConfirmText('')
                }}
                className="px-4 py-2 text-xs text-text-secondary hover:text-text-primary transition-colors"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
