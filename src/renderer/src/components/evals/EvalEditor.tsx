/**
 * EvalEditor — form for creating or editing an eval definition.
 * Supports all eval types: rule, llm_judge, similarity, metric.
 * Includes inline test runner with sample input.
 * Matches SkillEditor quality: Write/Preview toggle, markdown toolbar,
 * live validation, keyword tag chips, visual weight slider.
 */

import { useState, useEffect, useId, useRef, useCallback } from 'react'
import {
  X,
  Play,
  Loader2,
  CheckCircle2,
  XCircle,
  ChevronDown,
  Zap,
  ShieldAlert,
  GitMerge,
  Ruler,
  Brain,
  BarChart2,
  Code2,
  Eye,
  Bold,
  Italic,
  Heading2,
  List,
  Code,
  Plus,
  AlertTriangle,
} from 'lucide-react'
import { clsx } from 'clsx'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useEvalStore } from '../../store/evalStore'
import { PrivacyDisclosureModal } from './PrivacyDisclosureModal'
import type {
  EvalDefinition,
  EvalType,
  EvalPriority,
  EvalScope,
} from '../../../../shared/eval-types'

// ─── Type metadata ───────────────────────────────────────────────────────────

const EVAL_TYPES: {
  value: EvalType
  label: string
  desc: string
  color: string
  icon: React.ReactNode
}[] = [
  {
    value: 'rule',
    label: 'Rule',
    desc: 'Regex, keyword, length, or JSON schema — runs instantly, no LLM needed',
    color: '#0c90f5',
    icon: <Ruler size={14} />,
  },
  {
    value: 'llm_judge',
    label: 'LLM Judge',
    desc: 'AWS Bedrock model grades the response against your judge prompt',
    color: '#a855f7',
    icon: <Brain size={14} />,
  },
  {
    value: 'metric',
    label: 'Metric',
    desc: 'Latency, token count, or tool call thresholds — no external calls',
    color: '#10b981',
    icon: <BarChart2 size={14} />,
  },
  {
    value: 'similarity',
    label: 'Similarity',
    desc: 'Cosine similarity to a reference answer via embedding comparison',
    color: '#f59e0b',
    icon: <GitMerge size={14} />,
  },
]

// ─── Test result card ─────────────────────────────────────────────────────────

interface TestResult {
  passed: boolean
  score: number
  durationMs?: number
  reasoning?: string
  detail?: string
  errorMessage?: string
}

function TestResultCard({ result }: Readonly<{ result: TestResult }>) {
  const message = result.reasoning ?? result.detail
  return (
    <div
      className={clsx(
        'flex items-start gap-2 px-3 py-2.5 rounded-lg text-xs border',
        result.passed
          ? 'bg-accent-green/10 border-accent-green/30'
          : 'bg-accent-red/10 border-accent-red/30'
      )}
    >
      {result.passed ? (
        <CheckCircle2 size={13} className="text-accent-green mt-0.5 shrink-0" />
      ) : (
        <XCircle size={13} className="text-accent-red mt-0.5 shrink-0" />
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 font-medium">
          <span>{result.passed ? 'PASS' : 'FAIL'}</span>
          <span
            className={clsx(
              'tabular-nums',
              result.passed ? 'text-accent-green' : 'text-accent-red'
            )}
          >
            {(result.score * 100).toFixed(0)}%
          </span>
          {result.durationMs !== undefined && (
            <span className="text-text-muted font-normal">{result.durationMs}ms</span>
          )}
        </div>
        {message && <p className="text-text-muted mt-0.5 leading-snug">{message}</p>}
        {result.errorMessage && <p className="text-accent-red mt-0.5">{result.errorMessage}</p>}
      </div>
    </div>
  )
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface EvalEditorProps {
  defId?: string
  onClose: () => void
  onSaved?: (def: EvalDefinition) => void
}

export function EvalEditor({ defId, onClose, onSaved }: Readonly<EvalEditorProps>) {
  const {
    defs,
    createDef,
    updateDef,
    testDef,
    testResult,
    testResultDefId,
    isTestRunning,
    clearTestResult,
  } = useEvalStore()
  const existing = defId ? defs.find((d) => d.id === defId) : null

  const uid = useId()
  const nameId = `${uid}-name`
  const descId = `${uid}-desc`
  const priorityId = `${uid}-priority`
  const scopeId = `${uid}-scope`

  const [name, setName] = useState(existing?.name ?? '')
  const [description, setDescription] = useState(existing?.description ?? '')
  const [evalType, setEvalType] = useState<EvalType>(existing?.type ?? 'rule')
  const [priority, setPriority] = useState<EvalPriority>(existing?.priority ?? 'normal')
  const [scope, setScope] = useState<EvalScope>(existing?.scope ?? 'all')
  const [weight, setWeight] = useState(existing?.weight ?? 1)
  const [config, setConfig] = useState<Record<string, unknown>>(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (existing?.config as any) ?? { ruleType: 'keyword_contains', keywords: [] }
  )
  const [testInput, setTestInput] = useState('')
  const [testOutput, setTestOutput] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // REQ-10: Privacy disclosure gate — track whether LLM judge disclosure has been accepted
  const [llmJudgeDisclosed, setLlmJudgeDisclosed] = useState(false)
  const [showDisclosure, setShowDisclosure] = useState(false)
  // REQ-12: hasPassingTest gate — Activate button disabled until a test passes
  const [hasPassingTest, setHasPassingTest] = useState(existing?.hasPassingTest ?? false)
  const [activating, setActivating] = useState(false)
  const saveGuard = useRef(false)

  // Load disclosure setting once on mount
  useEffect(() => {
    void useEvalStore
      .getState()
      .loadSettings()
      .then(() => {
        const disclosed = useEvalStore.getState().settings['eval.llmJudgeDisclosed'] as
          | boolean
          | undefined
        setLlmJudgeDisclosed(disclosed === true)
      })
  }, [])

  // Reset config to type default when type changes (new evals only)
  useEffect(() => {
    if (existing) return
    if (evalType === 'rule') setConfig({ ruleType: 'keyword_contains', keywords: [] })
    else if (evalType === 'llm_judge')
      setConfig({
        modelId: 'anthropic.claude-3-5-haiku-20241022-v1:0',
        systemPrompt: 'You are a fair, impartial evaluator of AI assistant responses.',
        judgePrompt:
          'Rate the response on a scale of 0.0–1.0 for accuracy, helpfulness, and clarity. Respond only as JSON: {"score": <0.0-1.0>, "reasoning": "<brief reason>", "confidence": <0.0-1.0>}',
        passThreshold: 0.7,
        maxTokens: 256,
      })
    else if (evalType === 'metric')
      setConfig({ field: 'latency_ms', operator: 'lte', threshold: 5000 })
    else setConfig({ referenceAnswer: '', passThreshold: 0.8 })
    setTestInput('')
    setTestOutput('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evalType])

  const doSave = async () => {
    if (saveGuard.current) return // prevent double-save from rapid clicks
    if (!name.trim()) {
      setError('Name is required')
      return
    }
    saveGuard.current = true
    setSaving(true)
    setError(null)
    try {
      let saved: EvalDefinition | null = null
      const evalConfig = config as unknown as EvalDefinition['config']
      if (existing) {
        saved = await updateDef(existing.id, {
          name,
          description,
          type: evalType,
          priority,
          scope,
          weight,
          config: evalConfig,
        })
      } else {
        saved = await createDef({
          name,
          description,
          type: evalType,
          priority,
          scope,
          weight,
          config: evalConfig,
          status: 'draft',
          version: 1,
          hasPassingTest: false,
          profileIds: [],
        })
      }
      if (saved) {
        onSaved?.(saved)
        onClose()
      }
    } finally {
      saveGuard.current = false
      setSaving(false)
    }
  }

  const handleSave = async () => {
    // REQ-10: Gate LLM judge evals on privacy disclosure
    if (evalType === 'llm_judge' && !llmJudgeDisclosed) {
      setShowDisclosure(true)
      return
    }
    await doSave()
  }

  const handleDisclosureAccept = async () => {
    await useEvalStore.getState().saveSettings({ 'eval.llmJudgeDisclosed': true })
    setLlmJudgeDisclosed(true)
    setShowDisclosure(false)
    await doSave()
  }

  const handleActivate = async () => {
    if (!existing || !hasPassingTest) return
    setActivating(true)
    try {
      await updateDef(existing.id, { status: 'active' })
      onClose()
    } finally {
      setActivating(false)
    }
  }

  const handleTest = async () => {
    if (!testInput.trim() || !defId) return
    if (evalType === 'llm_judge' && !testOutput.trim()) return
    clearTestResult()
    await testDef(defId, {
      input: testInput,
      ...(evalType === 'llm_judge' ? { expectedOutput: testOutput } : {}),
    })
  }

  // Clear any test result that belongs to a *different* eval so a previous
  // passing result does not carry over and unlock Activate on the newly
  // selected eval.
  useEffect(() => {
    if (testResultDefId !== null && testResultDefId !== defId) {
      clearTestResult()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defId])

  // When a test passes, mark hasPassingTest so Activate is enabled
  useEffect(() => {
    // Only act when the result belongs to THIS eval — never bleed across evals
    if (testResult?.passed && defId && testResultDefId === defId) {
      setHasPassingTest(true)
      void updateDef(defId, { hasPassingTest: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testResult, testResultDefId])

  const activeMeta = EVAL_TYPES.find((t) => t.value === evalType)

  return (
    <div className="flex flex-col h-full bg-surface-base">
      {/* REQ-10: Privacy disclosure modal overlay */}
      {showDisclosure && (
        <PrivacyDisclosureModal
          onAccept={() => void handleDisclosureAccept()}
          onCancel={() => setShowDisclosure(false)}
        />
      )}

      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-border-subtle shrink-0 bg-surface-raised">
        <div className="flex items-center gap-2 min-w-0">
          <span style={{ color: activeMeta?.color }}>{activeMeta?.icon}</span>
          <h2 className="text-sm font-semibold text-text-primary truncate">
            {existing ? `Edit: ${existing.name}` : 'New Eval'}
          </h2>
          {existing && (
            <span
              className="text-2xs font-medium px-2 py-0.5 rounded-full border shrink-0"
              style={{
                color: activeMeta?.color,
                borderColor: `${activeMeta?.color}40`,
                backgroundColor: `${activeMeta?.color}15`,
              }}
            >
              {activeMeta?.label}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-text-muted hover:text-text-primary transition-colors shrink-0"
          aria-label="Close"
        >
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {error && (
          <div className="flex items-center gap-2 mx-5 mt-4 px-3 py-2 bg-accent-red/10 border border-accent-red/30 rounded-lg text-xs text-accent-red">
            <XCircle size={13} className="shrink-0" /> {error}
          </div>
        )}

        {/* Identity */}
        <section className="px-5 pt-5 pb-5 space-y-3 border-b border-border-subtle">
          <p className="text-2xs font-semibold text-text-muted uppercase tracking-wider">
            Identity
          </p>
          <div>
            <label htmlFor={nameId} className="block text-xs font-medium text-text-secondary mb-1">
              Name <span className="text-accent-red">*</span>
            </label>
            <input
              id={nameId}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Response contains disclaimer"
              className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue focus:border-accent-blue transition-colors"
            />
          </div>
          <div>
            <label htmlFor={descId} className="block text-xs font-medium text-text-secondary mb-1">
              Description
            </label>
            <input
              id={descId}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What does this eval check? When is it used?"
              className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue focus:border-accent-blue transition-colors"
            />
          </div>
        </section>

        {/* Eval type */}
        <section className="px-5 pt-5 pb-5 border-b border-border-subtle">
          <p className="text-2xs font-semibold text-text-muted uppercase tracking-wider mb-3">
            Eval Type
          </p>
          <div className="grid grid-cols-2 gap-2">
            {EVAL_TYPES.map(({ value, label, desc, color, icon }) => (
              <button
                key={value}
                type="button"
                onClick={() => setEvalType(value)}
                className={clsx(
                  'text-left p-3 rounded-xl border text-xs transition-all',
                  evalType === value
                    ? 'shadow-sm'
                    : 'border-border-default bg-surface-sunken text-text-secondary hover:border-border-strong hover:bg-surface-raised'
                )}
                style={
                  evalType === value
                    ? { borderColor: `${color}55`, backgroundColor: `${color}12` }
                    : {}
                }
              >
                <div className="flex items-center gap-1.5 mb-1">
                  <span style={{ color: evalType === value ? color : 'var(--color-text-muted)' }}>
                    {icon}
                  </span>
                  <span
                    className="font-semibold"
                    style={{
                      color: evalType === value ? color : 'var(--color-text-secondary)',
                    }}
                  >
                    {label}
                  </span>
                </div>
                <div className="text-text-muted text-2xs leading-snug">{desc}</div>
              </button>
            ))}
          </div>
        </section>

        {/* Config */}
        <section className="px-5 pt-5 pb-5 border-b border-border-subtle">
          <p className="text-2xs font-semibold text-text-muted uppercase tracking-wider mb-3">
            Configuration
          </p>
          <ConfigEditor uid={uid} evalType={evalType} config={config} onChange={setConfig} />
        </section>

        {/* Run settings */}
        <section className="px-5 pt-5 pb-5 border-b border-border-subtle space-y-4">
          <p className="text-2xs font-semibold text-text-muted uppercase tracking-wider">
            Run Settings
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor={priorityId}
                className="block text-xs font-medium text-text-secondary mb-1"
              >
                Priority
              </label>
              <div className="relative">
                <select
                  id={priorityId}
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as EvalPriority)}
                  className="w-full appearance-none bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
                >
                  <option value="normal">Normal</option>
                  <option value="critical">Critical</option>
                </select>
                <ChevronDown
                  size={13}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
                />
              </div>
              {priority === 'critical' && (
                <p className="text-2xs text-accent-orange mt-1 flex items-center gap-1">
                  <ShieldAlert size={10} /> A fail forces composite score to 0
                </p>
              )}
            </div>
            <div>
              <label
                htmlFor={scopeId}
                className="block text-xs font-medium text-text-secondary mb-1"
              >
                Scope
              </label>
              <div className="relative">
                <select
                  id={scopeId}
                  value={scope}
                  onChange={(e) => setScope(e.target.value as EvalScope)}
                  className="w-full appearance-none bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
                >
                  <option value="all">All modes</option>
                  <option value="chat">Chat only</option>
                  <option value="skill">Skills only</option>
                  <option value="workflow">Workflows only</option>
                </select>
                <ChevronDown
                  size={13}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
                />
              </div>
            </div>
          </div>

          {/* Weight slider */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor={`${uid}-weight`} className="text-xs font-medium text-text-secondary">
                Weight
              </label>
              <div className="flex items-center gap-2">
                <span
                  className="text-2xs px-1.5 py-0.5 rounded font-mono border"
                  style={{
                    color: weight === 0 ? 'var(--text-muted)' : 'var(--accent-blue)',
                    borderColor:
                      weight === 0 ? 'var(--border-subtle)' : 'rgb(var(--c-accent-blue) / 0.14)',
                    backgroundColor:
                      weight === 0 ? 'transparent' : 'rgb(var(--c-accent-blue) / 0.06)',
                  }}
                >
                  {weight === 0 ? 'ignored' : `${weight.toFixed(1)}×`}
                </span>
              </div>
            </div>
            <div className="relative py-1">
              <input
                id={`${uid}-weight`}
                type="range"
                min={0}
                max={10}
                step={0.1}
                value={weight}
                onChange={(e) => setWeight(Number.parseFloat(e.target.value))}
                className="w-full h-1.5 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:w-[14px] [&::-webkit-slider-thumb]:h-[14px] [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-accent-blue [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:w-[14px] [&::-moz-range-thumb]:h-[14px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-accent-blue [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:cursor-pointer"
                style={{
                  background: `linear-gradient(to right, var(--accent-blue) 0%, var(--accent-blue) ${weight * 10}%, var(--border-default) ${weight * 10}%, var(--border-default) 100%)`,
                }}
              />
              {/* Tick marks */}
              <div
                className="absolute left-0 right-0 flex justify-between px-0.5 pointer-events-none"
                style={{ top: '18px' }}
              >
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((tick) => (
                  <div
                    key={tick}
                    className="w-px h-1"
                    style={{
                      backgroundColor:
                        tick <= weight
                          ? 'rgb(var(--c-accent-blue) / 0.38)'
                          : 'var(--border-subtle)',
                    }}
                  />
                ))}
              </div>
            </div>
            <div className="flex justify-between text-2xs text-text-muted mt-3">
              <span>0 &mdash; ignored</span>
              <span>5 &mdash; normal</span>
              <span>10 &mdash; dominant</span>
            </div>
            <p className="text-2xs text-text-muted mt-1">
              {'Relative influence in composite score: '}
              <code className="font-mono">&Sigma;(score &times; weight) / &Sigma;(weight)</code>
            </p>
          </div>
        </section>

        {/* Inline test */}
        <section className="px-5 pt-5 pb-6 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-2xs font-semibold text-text-muted uppercase tracking-wider">
              Inline Test
            </p>
            {!defId && (
              <span className="text-2xs text-text-muted italic">Save first to enable</span>
            )}
          </div>
          <InlineTestPanel
            uid={uid}
            evalType={evalType}
            config={config}
            defId={defId}
            testInput={testInput}
            setTestInput={setTestInput}
            testOutput={testOutput}
            setTestOutput={setTestOutput}
            isTestRunning={isTestRunning}
            testResult={testResult ?? undefined}
            onRun={() => void handleTest()}
          />
        </section>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-border-subtle shrink-0 bg-surface-raised">
        <div className="text-xs text-text-muted">
          {existing && (
            <span>
              v{existing.version}&nbsp;&middot;&nbsp;
              {existing.status === 'active' && <span className="text-accent-green">Active</span>}
              {existing.status === 'archived' && <span className="text-text-muted">Archived</span>}
              {existing.status !== 'active' && existing.status !== 'archived' && (
                <span className="text-accent-orange">Draft</span>
              )}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-sm text-text-secondary hover:text-text-primary hover:bg-surface-overlay transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-surface-overlay border border-border-default text-text-secondary rounded-lg text-sm font-medium hover:bg-surface-raised hover:text-text-primary disabled:opacity-50 transition-colors"
          >
            {saving && <Loader2 size={13} className="animate-spin" />}
            {existing ? 'Save Changes' : 'Save Draft'}
          </button>
          {existing && (
            <div className="relative group">
              <button
                type="button"
                onClick={() => void handleActivate()}
                disabled={activating || !hasPassingTest}
                title={
                  hasPassingTest ? 'Activate this eval' : 'Run a passing test before activating'
                }
                className="flex items-center gap-1.5 px-4 py-1.5 bg-accent-green/90 text-white rounded-lg text-sm font-medium hover:bg-accent-green disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {activating ? <Loader2 size={13} className="animate-spin" /> : <Zap size={13} />}
                Activate
              </button>
              {!hasPassingTest && (
                <div className="absolute bottom-full right-0 mb-1 px-2 py-1 bg-surface-overlay border border-border-default rounded-lg text-2xs text-text-muted whitespace-nowrap pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity z-10">
                  Run a passing test before activating
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// \u2500\u2500\u2500 Test result card \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\n\ninterface TestResult {\n  passed: boolean\n  score: number\n  durationMs?: number\n  reasoning?: string\n  errorMessage?: string\n}\n\nfunction TestResultCard({ result }: { result: TestResult }) {\n  return (\n    <div\n      className={clsx(\n        'flex items-start gap-2 px-3 py-2.5 rounded-lg text-xs border',\n        result.passed\n          ? 'bg-accent-green/10 border-accent-green/30'\n          : 'bg-accent-red/10 border-accent-red/30'\n      )}\n    >\n      {result.passed ? (\n        <CheckCircle2 size={13} className=\"text-accent-green mt-0.5 shrink-0\" />\n      ) : (\n        <XCircle size={13} className=\"text-accent-red mt-0.5 shrink-0\" />\n      )}\n      <div className=\"flex-1 min-w-0\">\n        <div className=\"flex items-center gap-2 font-medium\">\n          <span>{result.passed ? 'PASS' : 'FAIL'}</span>\n          <span\n            className={clsx(\n              'tabular-nums',\n              result.passed ? 'text-accent-green' : 'text-accent-red'\n            )}\n          >\n            {(result.score * 100).toFixed(0)}%\n          </span>\n          {result.durationMs !== undefined && (\n            <span className=\"text-text-muted font-normal\">{result.durationMs}ms</span>\n          )}\n        </div>\n        {result.reasoning && (\n          <p className=\"text-text-muted mt-0.5 leading-snug\">{result.reasoning}</p>\n        )}\n        {result.errorMessage && (\n          <p className=\"text-accent-red mt-0.5\">{result.errorMessage}</p>\n        )}\n      </div>\n    </div>\n  )\n}

// ─── Inline test panel ───────────────────────────────────────────────────────

interface InlineTestPanelProps {
  uid: string
  evalType: EvalType
  config: Record<string, unknown>
  defId?: string
  testInput: string
  setTestInput: (v: string) => void
  testOutput: string
  setTestOutput: (v: string) => void
  isTestRunning: boolean
  testResult?: TestResult
  onRun: () => void
}

function InlineTestPanel({
  uid,
  evalType,
  config,
  defId,
  testInput,
  setTestInput,
  testOutput,
  setTestOutput,
  isTestRunning,
  testResult,
  onRun,
}: Readonly<InlineTestPanelProps>) {
  const inputId = `${uid}-test`

  let inputLabel = 'Agent response to evaluate'
  if (evalType === 'llm_judge') inputLabel = 'User message (query sent to agent)'
  else if (evalType === 'similarity') inputLabel = 'Agent response to compare against reference'

  let inputPlaceholder = 'Paste a sample agent response here\u2026'
  if (evalType === 'llm_judge') inputPlaceholder = 'The query sent to the agent\u2026'
  else if (evalType === 'similarity')
    inputPlaceholder =
      'Paste the agent\u2019s response \u2014 will be compared to your reference answer\u2026'

  const isDisabled =
    !testInput.trim() || (evalType === 'llm_judge' && !testOutput.trim()) || isTestRunning || !defId

  return (
    <div
      className={clsx(
        'rounded-xl border border-border-subtle p-4 space-y-3 transition-opacity',
        defId ? '' : 'opacity-50 pointer-events-none'
      )}
    >
      {evalType === 'metric' ? (
        <>
          <div>
            <label htmlFor={inputId} className="block text-xs font-medium text-text-secondary mb-1">
              Test value{' '}
              <span className="text-text-muted font-normal">
                ({(config.field as string) ?? 'latency_ms'})
              </span>
            </label>
            <input
              id={inputId}
              type="number"
              min={0}
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              placeholder={`e.g. ${(config.threshold as number) ?? 5000}`}
              className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
            />
            <p className="text-2xs text-text-muted mt-1">
              {'Will check: '}
              <code className="font-mono text-accent-blue">
                {`${(config.field as string) ?? '?'} ${(config.operator as string) ?? '?'} ${(config.threshold as number) ?? '?'}`}
              </code>
            </p>
          </div>
          <RunTestButton
            isRunning={isTestRunning}
            disabled={!testInput.trim() || isTestRunning || !defId}
            onRun={onRun}
          />
          {testResult && <TestResultCard result={testResult} />}
        </>
      ) : (
        <>
          <div>
            <label htmlFor={inputId} className="block text-xs font-medium text-text-secondary mb-1">
              {inputLabel}
            </label>
            <textarea
              id={inputId}
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              placeholder={inputPlaceholder}
              rows={3}
              className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-xs text-text-primary placeholder-text-muted font-mono focus:outline-none focus:ring-1 focus:ring-accent-blue resize-none"
            />
          </div>

          {evalType === 'llm_judge' && (
            <div>
              <label
                htmlFor={`${inputId}-output`}
                className="block text-xs font-medium text-text-secondary mb-1"
              >
                Agent response{' '}
                <span className="text-text-muted font-normal">
                  (the LLM reply &mdash; this is what gets evaluated)
                </span>
              </label>
              <textarea
                id={`${inputId}-output`}
                value={testOutput}
                onChange={(e) => setTestOutput(e.target.value)}
                placeholder="Paste the agent's response here…"
                rows={3}
                className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-xs text-text-primary placeholder-text-muted font-mono focus:outline-none focus:ring-1 focus:ring-accent-blue resize-none"
              />
            </div>
          )}

          <RunTestButton isRunning={isTestRunning} disabled={isDisabled} onRun={onRun} />
          {testResult && <TestResultCard result={testResult} />}
        </>
      )}
    </div>
  )
}

function RunTestButton({
  isRunning,
  disabled,
  onRun,
}: Readonly<{ isRunning: boolean; disabled: boolean; onRun: () => void }>) {
  return (
    <button
      type="button"
      onClick={onRun}
      disabled={disabled}
      className="flex items-center gap-1.5 px-3 py-1.5 bg-accent-blue text-white rounded-lg text-xs font-medium hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
    >
      {isRunning ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
      Run Test
    </button>
  )
}

// ─── Config editors per type ─────────────────────────────────────────────────

interface ConfigEditorProps {
  uid: string
  evalType: EvalType
  config: Record<string, unknown>
  onChange: (c: Record<string, unknown>) => void
}

function ConfigEditor({ uid, evalType, config, onChange }: Readonly<ConfigEditorProps>) {
  const upd = (key: string, value: unknown) => onChange({ ...config, [key]: value })
  if (evalType === 'rule')
    return <RuleConfigEditor uid={uid} config={config} upd={upd} onChange={onChange} />
  if (evalType === 'llm_judge')
    return <LlmJudgeConfigEditor uid={uid} config={config} upd={upd} onChange={onChange} />
  if (evalType === 'metric')
    return <MetricConfigEditor uid={uid} config={config} upd={upd} onChange={onChange} />
  return <SimilarityConfigEditor uid={uid} config={config} upd={upd} />
}

interface EditorProps {
  uid: string
  config: Record<string, unknown>
  upd: (k: string, v: unknown) => void
  onChange?: (c: Record<string, unknown>) => void
}

// ─── Rule config ──────────────────────────────────────────────────────────────

function RuleConfigEditor({ uid, config, upd, onChange }: Readonly<EditorProps>) {
  const ruleType = (config.ruleType as string) ?? 'keyword_contains'
  const ruleTypeId = `${uid}-ruleType`
  const patternId = `${uid}-pattern`
  const flagsId = `${uid}-flags`
  const lengthId = `${uid}-length`
  const schemaId = `${uid}-schema`
  const codeId = `${uid}-code`
  const [newKeyword, setNewKeyword] = useState('')
  const [regexError, setRegexError] = useState<string | null>(null)
  const [jsonError, setJsonError] = useState<string | null>(null)

  const keywords = (config.keywords as string[]) ?? []

  const addKeyword = () => {
    const kw = newKeyword.trim()
    if (!kw || keywords.includes(kw)) return
    upd('keywords', [...keywords, kw])
    setNewKeyword('')
  }

  const removeKeyword = (kw: string) => {
    upd(
      'keywords',
      keywords.filter((k) => k !== kw)
    )
  }

  const validateRegex = (pattern: string, flags: string) => {
    try {
      // eslint-disable-next-line no-new
      new RegExp(pattern, flags)
      setRegexError(null)
    } catch (e: unknown) {
      setRegexError(e instanceof Error ? e.message : 'Invalid regex')
    }
  }

  const ruleHints: Record<string, string> = {
    keyword_contains: 'Response must contain ALL listed keywords (case-insensitive)',
    keyword_excludes: 'Response must not contain ANY listed keyword (case-insensitive)',
    regex: 'Response must match the regular expression',
    json_schema: 'Response must be valid JSON conforming to the schema',
    length_min: 'Response character count must be ≥ threshold',
    length_max: 'Response character count must be ≤ threshold',
    custom_js: 'Run custom JavaScript logic in an isolated sandbox (node:vm)',
  }

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor={ruleTypeId} className="block text-xs font-medium text-text-secondary mb-1">
          Rule Type
        </label>
        <div className="relative">
          <select
            id={ruleTypeId}
            value={ruleType}
            onChange={(e) => {
              const newType = e.target.value
              // Atomically set ruleType + initialize length defaults so the
              // executor never falls back to 0/Infinity due to undefined fields
              const next: Record<string, unknown> = { ...config, ruleType: newType }
              if (newType === 'length_min' && next.minLength === undefined) next.minLength = 50
              if (newType === 'length_max' && next.maxLength === undefined) next.maxLength = 2000
              onChange?.(next)
            }}
            className="w-full appearance-none bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
          >
            <option value="keyword_contains">Keyword Contains</option>
            <option value="keyword_excludes">Keyword Excludes</option>
            <option value="regex">Regex Match</option>
            <option value="json_schema">JSON Schema</option>
            <option value="length_min">Minimum Length</option>
            <option value="length_max">Maximum Length</option>
            <option value="custom_js">Custom JS</option>
          </select>
          <ChevronDown
            size={13}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
          />
        </div>
        <p className="text-2xs text-text-muted mt-1">{ruleHints[ruleType]}</p>
      </div>

      {(ruleType === 'keyword_contains' || ruleType === 'keyword_excludes') && (
        <div>
          <p className="block text-xs font-medium text-text-secondary mb-2">
            Keywords{' '}
            <span className="text-text-muted font-normal">
              ({ruleType === 'keyword_contains' ? 'ALL must appear' : 'NONE must appear'})
            </span>
          </p>
          <div className="flex flex-wrap gap-1.5 mb-2 min-h-[28px]">
            {keywords.length === 0 && (
              <span className="text-2xs text-text-muted italic self-center">No keywords yet</span>
            )}
            {keywords.map((kw) => (
              <span
                key={kw}
                className="inline-flex items-center gap-1 px-2 py-0.5 bg-accent-blue/15 border border-accent-blue/30 text-accent-blue rounded-full text-2xs font-mono"
              >
                {kw}
                <button
                  type="button"
                  onClick={() => removeKeyword(kw)}
                  className="hover:text-accent-red transition-colors ml-0.5"
                  aria-label={`Remove "${kw}"`}
                >
                  <X size={9} />
                </button>
              </span>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              value={newKeyword}
              onChange={(e) => setNewKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addKeyword()
                }
              }}
              placeholder="Type a keyword, press Enter…"
              className="flex-1 bg-surface-sunken border border-border-default rounded-lg px-3 py-1.5 text-xs font-mono text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
            />
            <button
              type="button"
              onClick={addKeyword}
              disabled={!newKeyword.trim()}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-accent-blue/20 text-accent-blue rounded-lg text-xs font-medium hover:bg-accent-blue/30 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <Plus size={11} /> Add
            </button>
          </div>
        </div>
      )}

      {ruleType === 'regex' && (
        <div className="space-y-2">
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label
                htmlFor={patternId}
                className="block text-xs font-medium text-text-secondary mb-1"
              >
                Pattern
              </label>
              <input
                id={patternId}
                value={(config.pattern as string) ?? ''}
                onChange={(e) => {
                  upd('pattern', e.target.value)
                  validateRegex(e.target.value, (config.flags as string) ?? 'gi')
                }}
                placeholder="\\d{3}-\\d{2}"
                className={clsx(
                  'w-full bg-surface-sunken border rounded-lg px-3 py-2 text-xs font-mono text-text-primary focus:outline-none focus:ring-1 transition-colors',
                  regexError
                    ? 'border-accent-red/60 focus:ring-accent-red/30'
                    : 'border-border-default focus:ring-accent-blue'
                )}
              />
            </div>
            <div>
              <label
                htmlFor={flagsId}
                className="block text-xs font-medium text-text-secondary mb-1"
              >
                Flags
              </label>
              <input
                id={flagsId}
                value={(config.flags as string) ?? 'gi'}
                onChange={(e) => {
                  upd('flags', e.target.value)
                  validateRegex((config.pattern as string) ?? '', e.target.value)
                }}
                className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-xs font-mono text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
              />
            </div>
          </div>
          {regexError && (
            <div className="flex items-center gap-1.5 text-2xs text-accent-red px-2.5 py-1.5 bg-accent-red/8 rounded-lg border border-accent-red/20">
              <AlertTriangle size={11} className="shrink-0" />
              {regexError}
            </div>
          )}
          {!regexError && Boolean(config.pattern) && (
            <div className="text-2xs text-accent-green flex items-center gap-1.5 px-1">
              <CheckCircle2 size={11} /> Valid regex
            </div>
          )}
        </div>
      )}

      {(ruleType === 'length_min' || ruleType === 'length_max') && (
        <div>
          <label htmlFor={lengthId} className="block text-xs font-medium text-text-secondary mb-1">
            {ruleType === 'length_min'
              ? 'Minimum length (characters)'
              : 'Maximum length (characters)'}
          </label>
          <input
            id={lengthId}
            type="number"
            min={0}
            value={
              ruleType === 'length_min'
                ? ((config.minLength as number) ?? 50)
                : ((config.maxLength as number) ?? 2000)
            }
            onChange={(e) =>
              upd(
                ruleType === 'length_min' ? 'minLength' : 'maxLength',
                Number.parseInt(e.target.value) || 0
              )
            }
            className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
          />
          <p className="text-2xs text-text-muted mt-1">Counts visible characters (not tokens)</p>
        </div>
      )}

      {ruleType === 'json_schema' && (
        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor={schemaId} className="text-xs font-medium text-text-secondary">
              JSON Schema
            </label>
            {jsonError ? (
              <span className="text-2xs text-accent-red flex items-center gap-1">
                <AlertTriangle size={10} /> Invalid JSON
              </span>
            ) : (
              <span className="text-2xs text-accent-green flex items-center gap-1">
                <CheckCircle2 size={10} /> Valid JSON
              </span>
            )}
          </div>
          <textarea
            id={schemaId}
            value={JSON.stringify(config.schema ?? { type: 'object' }, null, 2)}
            onChange={(e) => {
              try {
                upd('schema', JSON.parse(e.target.value))
                setJsonError(null)
              } catch {
                setJsonError('Invalid JSON')
              }
            }}
            rows={7}
            spellCheck={false}
            className={clsx(
              'w-full bg-surface-sunken border rounded-lg px-3 py-2 text-xs font-mono text-text-primary focus:outline-none focus:ring-1 resize-none transition-colors',
              jsonError
                ? 'border-accent-red/60 focus:ring-accent-red/30'
                : 'border-border-default focus:ring-accent-blue'
            )}
          />
        </div>
      )}

      {ruleType === 'custom_js' && (
        <div>
          <label htmlFor={codeId} className="block text-xs font-medium text-text-secondary mb-1">
            Function body{' '}
            <span className="text-text-muted font-normal">
              receives: (output: string, context: object)
            </span>
          </label>
          <textarea
            id={codeId}
            value={(config.code as string) ?? '// return { passed: true, score: 1.0 }'}
            onChange={(e) => upd('code', e.target.value)}
            rows={7}
            spellCheck={false}
            className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-xs font-mono text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue resize-none"
          />
          <p className="text-2xs text-text-muted mt-1">
            Must return <code className="font-mono">{'{ passed: boolean, score: number }'}</code>{' '}
            &mdash; runs in an isolated sandbox
          </p>
        </div>
      )}
    </div>
  )
}

// ─── Reusable markdown field ──────────────────────────────────────────────────

interface MarkdownFieldProps {
  id: string
  label: string
  hint?: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  rows?: number
}

function MarkdownField({
  id,
  label,
  hint,
  value,
  onChange,
  placeholder,
  rows = 4,
}: Readonly<MarkdownFieldProps>) {
  const [preview, setPreview] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)

  const wrapSelection = useCallback(
    (prefix: string, suffix = prefix) => {
      const ta = taRef.current
      if (!ta) return
      const start = ta.selectionStart
      const end = ta.selectionEnd
      const selected = value.slice(start, end)
      const newText = value.slice(0, start) + prefix + selected + suffix + value.slice(end)
      onChange(newText)
      requestAnimationFrame(() => {
        ta.focus()
        ta.setSelectionRange(start + prefix.length, end + prefix.length)
      })
    },
    [value, onChange]
  )

  const insertAtCursor = useCallback(
    (text: string) => {
      const ta = taRef.current
      if (!ta) return
      const start = ta.selectionStart
      const newText = value.slice(0, start) + text + value.slice(start)
      onChange(newText)
      requestAnimationFrame(() => {
        ta.focus()
        ta.setSelectionRange(start + text.length, start + text.length)
      })
    },
    [value, onChange]
  )

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <div>
          <label htmlFor={id} className="block text-xs font-medium text-text-secondary">
            {label}
          </label>
          {hint && <p className="text-2xs text-text-muted mt-0.5">{hint}</p>}
        </div>
        <div className="flex items-center gap-0.5 bg-surface-overlay rounded-lg p-0.5 shrink-0 ml-2">
          <button
            type="button"
            onClick={() => setPreview(false)}
            className={clsx(
              'flex items-center gap-1 text-2xs px-2 py-0.5 rounded-md transition-colors',
              preview
                ? 'text-text-muted hover:text-text-secondary'
                : 'bg-surface-raised text-text-primary shadow-sm'
            )}
          >
            <Code2 size={9} /> Write
          </button>
          <button
            type="button"
            onClick={() => setPreview(true)}
            className={clsx(
              'flex items-center gap-1 text-2xs px-2 py-0.5 rounded-md transition-colors',
              preview
                ? 'bg-surface-raised text-text-primary shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            )}
          >
            <Eye size={9} /> Preview
          </button>
        </div>
      </div>

      {preview ? (
        <div className="min-h-[80px] px-3 py-2.5 text-xs bg-surface-sunken border border-border-subtle rounded-lg text-text-primary prose prose-sm dark:prose-invert max-w-none leading-relaxed overflow-auto">
          {value ? (
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{value}</ReactMarkdown>
          ) : (
            <span className="text-text-muted italic">Nothing to preview</span>
          )}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-0.5 mb-1 px-0.5">
            <button
              type="button"
              title="Bold"
              onMouseDown={(e) => {
                e.preventDefault()
                wrapSelection('**')
              }}
              className="w-6 h-6 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
            >
              <Bold size={11} />
            </button>
            <button
              type="button"
              title="Italic"
              onMouseDown={(e) => {
                e.preventDefault()
                wrapSelection('_')
              }}
              className="w-6 h-6 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
            >
              <Italic size={11} />
            </button>
            <button
              type="button"
              title="Heading"
              onMouseDown={(e) => {
                e.preventDefault()
                insertAtCursor('\n## ')
              }}
              className="w-6 h-6 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
            >
              <Heading2 size={11} />
            </button>
            <button
              type="button"
              title="List item"
              onMouseDown={(e) => {
                e.preventDefault()
                insertAtCursor('\n- ')
              }}
              className="w-6 h-6 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
            >
              <List size={11} />
            </button>
            <button
              type="button"
              title="Inline code"
              onMouseDown={(e) => {
                e.preventDefault()
                wrapSelection('`')
              }}
              className="w-6 h-6 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
            >
              <Code size={11} />
            </button>
          </div>
          <textarea
            id={id}
            ref={taRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            rows={rows}
            className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-xs text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue resize-none font-mono leading-relaxed"
          />
        </>
      )}
    </div>
  )
}

// ─── LLM Judge config ─────────────────────────────────────────────────────────

const JUDGE_PROVIDERS = [
  { id: 'bedrock', label: 'AWS Bedrock', subtitle: 'Set credentials in Settings' },
  { id: 'anthropic', label: 'Anthropic', subtitle: 'Set credentials in Settings' },
  { id: 'openai', label: 'OpenAI', subtitle: 'Set credentials in Settings' },
  { id: 'ollama', label: 'Ollama', subtitle: 'Local / self-hosted' },
] as const

const JUDGE_MODELS: Record<string, { value: string; label: string }[]> = {
  bedrock: [
    { value: 'anthropic.claude-3-5-haiku-20241022-v1:0', label: 'Claude 3.5 Haiku (fast, cheap)' },
    { value: 'anthropic.claude-3-5-sonnet-20241022-v2:0', label: 'Claude 3.5 Sonnet (balanced)' },
    { value: 'anthropic.claude-3-opus-20240229-v1:0', label: 'Claude 3 Opus (most accurate)' },
    { value: 'amazon.nova-lite-v1:0', label: 'Amazon Nova Lite (very fast)' },
    { value: 'amazon.nova-micro-v1:0', label: 'Amazon Nova Micro (ultra-fast)' },
  ],
  anthropic: [
    { value: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku (fast, cheap)' },
    { value: 'claude-3-5-sonnet-20241022', label: 'Claude 3.5 Sonnet (balanced)' },
    { value: 'claude-3-opus-20240229', label: 'Claude 3 Opus (most accurate)' },
  ],
  openai: [
    { value: 'gpt-4o-mini', label: 'GPT-4o Mini (fast, cheap)' },
    { value: 'gpt-4o', label: 'GPT-4o (balanced)' },
    { value: 'gpt-4-turbo', label: 'GPT-4 Turbo (most capable)' },
  ],
  ollama: [
    { value: 'llama3.2', label: 'Llama 3.2' },
    { value: 'mistral', label: 'Mistral' },
    { value: 'qwen2.5', label: 'Qwen 2.5' },
  ],
}

function LlmJudgeConfigEditor({ uid, config, upd, onChange }: Readonly<EditorProps>) {
  const modelId = `${uid}-model`
  const threshId = `${uid}-thresh`
  const tokensId = `${uid}-tokens`
  const [customModel, setCustomModel] = useState(false)

  const provider = (config.judgeProvider as string) ?? 'bedrock'
  const models = JUDGE_MODELS[provider] ?? JUDGE_MODELS['bedrock']!
  const isKnownModel = models.some((m) => m.value === (config.modelId as string))

  return (
    <div className="space-y-4">
      {/* Provider picker */}
      <div>
        <label className="block text-xs font-medium text-text-secondary mb-2">Judge Provider</label>
        <div className="grid grid-cols-4 gap-2">
          {JUDGE_PROVIDERS.map((p) => {
            const active = provider === p.id
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  const firstModel = JUDGE_MODELS[p.id]?.[0]?.value ?? ''
                  onChange?.({ ...config, judgeProvider: p.id, modelId: firstModel })
                  setCustomModel(false)
                }}
                className={`flex flex-col items-start px-3 py-2.5 rounded-lg border text-left transition-all ${
                  active
                    ? 'border-accent-blue bg-accent-blue/10 text-text-primary'
                    : 'border-border-default bg-surface-sunken text-text-muted hover:border-border-strong hover:text-text-secondary'
                }`}
              >
                <span className="text-xs font-semibold leading-tight">{p.label}</span>
                <span className="text-2xs mt-0.5 opacity-60 leading-tight">{p.subtitle}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Model picker */}
      <div>
        <label htmlFor={modelId} className="block text-xs font-medium text-text-secondary mb-1">
          Judge Model
        </label>
        {customModel || !isKnownModel ? (
          <div className="flex gap-2">
            <input
              id={modelId}
              value={(config.modelId as string) ?? ''}
              onChange={(e) => upd('modelId', e.target.value)}
              placeholder="e.g. llama3.2"
              className="flex-1 bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-xs font-mono text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
            />
            <button
              type="button"
              onClick={() => {
                setCustomModel(false)
                upd('modelId', models[0]?.value ?? '')
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs text-text-muted hover:text-text-secondary border border-border-default hover:bg-surface-overlay transition-colors"
            >
              Presets
            </button>
          </div>
        ) : (
          <div className="flex gap-2">
            <div className="relative flex-1">
              <select
                id={modelId}
                value={(config.modelId as string) ?? ''}
                onChange={(e) => upd('modelId', e.target.value)}
                className="w-full appearance-none bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
              >
                {models.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={13}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setCustomModel(true)}
              className="px-2.5 py-1.5 rounded-lg text-xs text-text-muted hover:text-text-secondary border border-border-default hover:bg-surface-overlay transition-colors"
            >
              Custom
            </button>
          </div>
        )}
      </div>

      <MarkdownField
        id={`${uid}-sys`}
        label="System Prompt"
        hint="Sets the judge persona and evaluation stance"
        value={(config.systemPrompt as string) ?? ''}
        onChange={(v) => upd('systemPrompt', v)}
        placeholder="You are a fair, impartial evaluator…"
        rows={3}
      />

      <MarkdownField
        id={`${uid}-judge`}
        label="Judge Prompt"
        hint="Appended after the agent response — must request JSON with a 0.0–1.0 score field"
        value={(config.judgePrompt as string) ?? ''}
        onChange={(v) => upd('judgePrompt', v)}
        placeholder='Rate 0.0–1.0. Respond only as JSON: {"score": <0.0-1.0>, "reasoning": "…", "confidence": <0.0-1.0>}'
        rows={5}
      />

      <div className="flex items-start gap-2 px-3 py-2 rounded-lg text-2xs text-accent-orange border border-accent-orange/20 bg-accent-orange/8">
        <AlertTriangle size={11} className="shrink-0 mt-0.5" />
        <span>
          Score must be a decimal <strong>0.0–1.0</strong>. Values outside this range are clamped.
          Do <strong>not</strong> use a 0–10 scale.
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={threshId} className="block text-xs font-medium text-text-secondary mb-1">
            Pass Threshold
          </label>
          <input
            id={threshId}
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={(config.passThreshold as number) ?? 0.7}
            onChange={(e) => upd('passThreshold', Number.parseFloat(e.target.value))}
            className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
          />
          <p className="text-2xs text-text-muted mt-1">0.0–1.0 · score ≥ threshold → PASS</p>
        </div>
        <div>
          <label htmlFor={tokensId} className="block text-xs font-medium text-text-secondary mb-1">
            Max Output Tokens
          </label>
          <input
            id={tokensId}
            type="number"
            min={64}
            max={1024}
            step={64}
            value={(config.maxTokens as number) ?? 256}
            onChange={(e) => upd('maxTokens', Number.parseInt(e.target.value))}
            className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
          />
          <p className="text-2xs text-text-muted mt-1">
            Keep low — judge only needs a short JSON reply
          </p>
        </div>
      </div>
    </div>
  )
}

// ─── Metric config ────────────────────────────────────────────────────────────

function MetricConfigEditor({ uid, config, upd, onChange }: Readonly<EditorProps>) {
  const fieldId = `${uid}-mfield`
  const opId = `${uid}-mop`
  const threshId = `${uid}-mthresh`

  const field = (config.field as string) ?? 'latency_ms'
  const operator = (config.operator as string) ?? 'lte'
  const threshold = (config.threshold as number) ?? 5000

  const FIELD_META: Record<string, { unit: string; hint: string; defaultVal: number }> = {
    latency_ms: {
      unit: 'ms',
      hint: 'Total time from user message to agent response',
      defaultVal: 5000,
    },
    input_tokens: {
      unit: 'tokens',
      hint: 'Token count of user message + context window',
      defaultVal: 4096,
    },
    output_tokens: { unit: 'tokens', hint: 'Tokens generated in the response', defaultVal: 2048 },
    tool_call_count: {
      unit: 'calls',
      hint: 'Number of tool / function calls made during the turn',
      defaultVal: 10,
    },
  }

  const meta = FIELD_META[field] ?? { unit: '', hint: '', defaultVal: 0 }
  const opLabels: Record<string, string> = { lt: '<', lte: '≤', gt: '>', gte: '≥', eq: '=' }

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor={fieldId} className="block text-xs font-medium text-text-secondary mb-1">
          Metric Field
        </label>
        <div className="relative">
          <select
            id={fieldId}
            value={field}
            onChange={(e) => {
              const newMeta = FIELD_META[e.target.value] ?? { defaultVal: 0 }
              // Single atomic call — avoids stale closure overwrite
              onChange?.({ ...config, field: e.target.value, threshold: newMeta.defaultVal })
            }}
            className="w-full appearance-none bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
          >
            <option value="latency_ms">Latency (ms)</option>
            <option value="input_tokens">Input Tokens</option>
            <option value="output_tokens">Output Tokens</option>
            <option value="tool_call_count">Tool Call Count</option>
          </select>
          <ChevronDown
            size={13}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
          />
        </div>
        {meta.hint && <p className="text-2xs text-text-muted mt-1">{meta.hint}</p>}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={opId} className="block text-xs font-medium text-text-secondary mb-1">
            Operator
          </label>
          <div className="relative">
            <select
              id={opId}
              value={operator}
              onChange={(e) => upd('operator', e.target.value)}
              className="w-full appearance-none bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
            >
              <option value="lt">&lt; (less than)</option>
              <option value="lte">≤ (at most)</option>
              <option value="gt">&gt; (greater than)</option>
              <option value="gte">≥ (at least)</option>
              <option value="eq">= (exactly)</option>
            </select>
            <ChevronDown
              size={13}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
            />
          </div>
        </div>
        <div>
          <label htmlFor={threshId} className="block text-xs font-medium text-text-secondary mb-1">
            Threshold ({meta.unit})
          </label>
          <input
            id={threshId}
            type="number"
            min={0}
            value={threshold}
            onChange={(e) => upd('threshold', Number.parseFloat(e.target.value) || 0)}
            className="w-full bg-surface-sunken border border-border-default rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
          />
        </div>
      </div>

      <div className="px-3 py-2 bg-surface-sunken rounded-lg border border-border-subtle text-xs text-text-muted">
        <span className="font-medium text-text-secondary">Passes when: </span>
        <code className="font-mono text-accent-blue">
          {field} {opLabels[operator] ?? operator} {threshold} {meta.unit}
        </code>
      </div>
    </div>
  )
}

// ─── Similarity config ────────────────────────────────────────────────────────

function getSimilarityLabel(t: number): string {
  if (t >= 0.95) return 'Near-duplicate'
  if (t >= 0.85) return 'Very similar'
  if (t >= 0.7) return 'Semantically close'
  if (t >= 0.5) return 'Related topic'
  return 'Any answer passes'
}

function SimilarityConfigEditor({ uid, config, upd }: Readonly<EditorProps>) {
  const threshId = `${uid}-sthresh`
  const thresh = (config.passThreshold as number) ?? 0.8

  const similarityLabel = getSimilarityLabel(thresh)

  return (
    <div className="space-y-4">
      <MarkdownField
        id={`${uid}-ref`}
        label="Reference Answer"
        hint="The ideal response — cosine similarity is measured between this and the agent response"
        value={(config.referenceAnswer as string) ?? ''}
        onChange={(v) => upd('referenceAnswer', v)}
        placeholder="Enter the ideal / expected response text here…"
        rows={5}
      />

      <div>
        <div className="flex items-center justify-between mb-1">
          <label htmlFor={threshId} className="block text-xs font-medium text-text-secondary">
            Pass Threshold
          </label>
          <span className="text-xs tabular-nums text-text-muted font-mono">
            {thresh.toFixed(2)} &mdash; {similarityLabel}
          </span>
        </div>
        <input
          id={threshId}
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={thresh}
          onChange={(e) => upd('passThreshold', Number.parseFloat(e.target.value))}
          className="w-full h-1.5 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:w-[14px] [&::-webkit-slider-thumb]:h-[14px] [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-accent-blue [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:w-[14px] [&::-moz-range-thumb]:h-[14px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-accent-blue [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:cursor-pointer"
          style={{
            background: `linear-gradient(to right, var(--accent-blue) 0%, var(--accent-blue) ${thresh * 100}%, var(--border-default) ${thresh * 100}%, var(--border-default) 100%)`,
          }}
        />
        <div className="flex justify-between text-2xs text-text-muted mt-0.5">
          <span>0.0 &mdash; any</span>
          <span>0.8 &mdash; good</span>
          <span>1.0 &mdash; exact</span>
        </div>
      </div>

      <div className="px-3 py-2 bg-surface-sunken rounded-lg border border-border-subtle text-2xs text-text-muted space-y-0.5">
        <p>
          <span className="text-text-secondary font-medium">Cosine similarity</span> = angle between
          embedding vectors (0.0–1.0).
        </p>
        <p>
          &ge; 0.9 near-duplicate &middot; 0.7–0.9 semantically close &middot; &lt; 0.7 different
          meaning
        </p>
      </div>
    </div>
  )
}
