import { useEffect, useMemo, useState } from 'react'
import {
  X,
  RotateCcw,
  Clock,
  ChevronDown,
  ChevronUp,
  GitBranch,
  Scissors,
  ArrowLeft,
} from 'lucide-react'
import { clsx } from 'clsx'
import { diff_match_patch } from 'diff-match-patch'

import { useWorkflowStore } from '../../store/workflowStore'
import { confirmDialog } from '../../lib/confirm'

interface WorkflowVersionHistoryProps {
  workflowId: string
  onClose: () => void
}

interface DiffPanel {
  fromVersion: number
  toVersion: number
  prevText: string
  currentText: string
}

const DIFF_INSERT = 1
const DIFF_DELETE = -1
const DIFF_EQUAL = 0
const CONTEXT_LINES = 3

interface LineEntry {
  type: 'add' | 'del' | 'same'
  text: string
  leftNum: number | null
  rightNum: number | null
}

function DiffLine({ line }: { line: LineEntry }): JSX.Element {
  const numCls = 'w-9 shrink-0 text-right pr-2 select-none text-2xs leading-5'
  if (line.type === 'add') {
    return (
      <div className="flex bg-accent-green/10 border-l-2 border-accent-green/50 hover:bg-accent-green/15 min-h-[20px]">
        <span className={`${numCls} text-transparent pl-2 select-none`}>0</span>
        <span className={`${numCls} text-accent-green/50`}>{line.rightNum}</span>
        <span className="w-5 shrink-0 text-center text-accent-green  leading-5">+</span>
        <span className="flex-1 pr-4 text-accent-green  whitespace-pre-wrap break-words leading-5">
          {line.text || ' '}
        </span>
      </div>
    )
  }
  if (line.type === 'del') {
    return (
      <div className="flex bg-accent-red/10 border-l-2 border-accent-red/50 hover:bg-accent-red/15 min-h-[20px]">
        <span className={`${numCls} text-accent-red/50  pl-2`}>{line.leftNum}</span>
        <span className={`${numCls} text-transparent select-none`}>0</span>
        <span className="w-5 shrink-0 text-center text-accent-red  leading-5">-</span>
        <span className="flex-1 pr-4 text-accent-red  line-through whitespace-pre-wrap break-words leading-5">
          {line.text || ' '}
        </span>
      </div>
    )
  }
  return (
    <div className="flex hover:bg-surface-overlay/30 min-h-[20px]">
      <span className={`${numCls} text-text-muted/30 pl-2`}>{line.leftNum}</span>
      <span className={`${numCls} text-text-muted/30`}>{line.rightNum}</span>
      <span className="w-5 shrink-0 text-center text-transparent leading-5 select-none">·</span>
      <span className="flex-1 pr-4 text-text-muted/50 whitespace-pre-wrap break-words leading-5">
        {line.text || ' '}
      </span>
    </div>
  )
}

/** Full-panel unified diff with line numbers and collapsible context. */
function FullDiff({ panel, onClose }: { panel: DiffPanel; onClose: () => void }): JSX.Element {
  const [expandedGroups, setExpandedGroups] = useState<Set<number>>(new Set())

  const { lineEntries, addedCount, deletedCount } = useMemo(() => {
    const dmp = new diff_match_patch()
    const { chars1, chars2, lineArray } = dmp.diff_linesToChars_(panel.prevText, panel.currentText)
    const diffs = dmp.diff_main(chars1, chars2, false)
    dmp.diff_charsToLines_(diffs, lineArray)
    const entries: LineEntry[] = []
    let leftNum = 0
    let rightNum = 0
    for (const [op, text] of diffs) {
      const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n')
      for (const line of lines) {
        if (op === DIFF_EQUAL) {
          leftNum++
          rightNum++
          entries.push({ type: 'same', text: line, leftNum, rightNum })
        } else if (op === DIFF_INSERT) {
          rightNum++
          entries.push({ type: 'add', text: line, leftNum: null, rightNum })
        } else if (op === DIFF_DELETE) {
          leftNum++
          entries.push({ type: 'del', text: line, leftNum, rightNum: null })
        }
      }
    }
    return {
      lineEntries: entries,
      addedCount: entries.filter((e) => e.type === 'add').length,
      deletedCount: entries.filter((e) => e.type === 'del').length,
    }
  }, [panel.prevText, panel.currentText])

  const renderGroups = useMemo(() => {
    const changedIdx = new Set<number>()
    lineEntries.forEach((l, i) => {
      if (l.type !== 'same') changedIdx.add(i)
    })
    const visible = new Set<number>()
    changedIdx.forEach((i) => {
      for (
        let j = Math.max(0, i - CONTEXT_LINES);
        j <= Math.min(lineEntries.length - 1, i + CONTEXT_LINES);
        j++
      ) {
        visible.add(j)
      }
    })
    type Group =
      | { type: 'lines'; items: LineEntry[] }
      | { type: 'collapsed'; count: number; startIdx: number }
    const groups: Group[] = []
    let i = 0
    while (i < lineEntries.length) {
      if (visible.has(i)) {
        const start = i
        while (i < lineEntries.length && visible.has(i)) i++
        groups.push({ type: 'lines', items: lineEntries.slice(start, i) })
      } else {
        const start = i
        while (i < lineEntries.length && !visible.has(i)) i++
        groups.push({ type: 'collapsed', count: i - start, startIdx: start })
      }
    }
    return groups
  }, [lineEntries])

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border-subtle shrink-0 bg-surface-raised">
        <div className="flex items-center gap-3">
          <button
            onClick={onClose}
            className="flex items-center gap-1 text-xs text-text-muted hover:text-text-secondary transition-colors"
          >
            <ArrowLeft size={13} />
            Back
          </button>
          <span className="text-border-subtle">|</span>
          <GitBranch size={12} className="text-accent-orange" />
          <span className="text-xs font-semibold text-text-primary">
            v{panel.fromVersion} → v{panel.toVersion}
          </span>
        </div>
        <div className="flex items-center gap-3 text-2xs font-medium">
          {addedCount > 0 && <span className="text-accent-green">+{addedCount} added</span>}
          {deletedCount > 0 && <span className="text-accent-red">-{deletedCount} removed</span>}
          {addedCount === 0 && deletedCount === 0 && (
            <span className="text-text-muted">No changes</span>
          )}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto font-mono text-xs bg-surface-sunken">
        {lineEntries.length === 0 ? (
          <div className="flex items-center justify-center h-32 text-xs text-text-muted">
            No differences found
          </div>
        ) : (
          renderGroups.map((group, gi) => {
            if (group.type === 'collapsed') {
              if (expandedGroups.has(gi)) {
                return (
                  <div key={gi}>
                    {lineEntries
                      .slice(group.startIdx, group.startIdx + group.count)
                      .map((line, li) => (
                        <DiffLine key={li} line={line} />
                      ))}
                  </div>
                )
              }
              return (
                <button
                  key={gi}
                  onClick={() => setExpandedGroups((prev) => new Set([...prev, gi]))}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-2xs text-text-muted bg-surface-raised/50 hover:bg-surface-overlay border-y border-border-subtle/40 transition-colors"
                >
                  <ChevronDown size={10} />
                  {group.count} unchanged line{group.count !== 1 ? 's' : ''} — click to expand
                </button>
              )
            }
            return (
              <div key={gi}>
                {group.items.map((line, li) => (
                  <DiffLine key={li} line={line} />
                ))}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

function stepsToText(steps: any[]): string {
  return steps
    .map(
      (s, i) => `${i + 1}. [${s.stepType ?? 'prompt'}] ${s.name ?? ''}: ${s.promptTemplate ?? ''}`
    )
    .join('\n')
}

export function WorkflowVersionHistory({
  workflowId,
  onClose,
}: WorkflowVersionHistoryProps): JSX.Element {
  const { workflows, versions, loadVersions, restoreVersion, pruneVersions } = useWorkflowStore()
  const workflow = workflows.find((w) => w.id === workflowId)
  const versionList = versions[workflowId] ?? []
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [diffPanel, setDiffPanel] = useState<DiffPanel | null>(null)

  useEffect(() => {
    loadVersions(workflowId)
  }, [workflowId]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleRestore = async (version: number): Promise<void> => {
    if (
      !(await confirmDialog(
        `Restore v${version}?`,
        'The current state will be saved as a new version.'
      ))
    )
      return
    await restoreVersion(workflowId, version)
    onClose()
  }

  if (diffPanel) {
    return (
      <div className="flex flex-col h-full bg-surface-raised border-l border-border-subtle w-full">
        <FullDiff panel={diffPanel} onClose={() => setDiffPanel(null)} />
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full bg-surface-raised border-l border-border-subtle w-full">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border-subtle shrink-0">
        <div className="flex items-center gap-2">
          <Clock size={13} className="text-text-muted" />
          <h3 className="text-xs font-semibold text-text-primary">Version History</h3>
          {versionList.length > 0 && (
            <span
              className={`text-2xs font-medium px-1.5 py-0.5 rounded-full ${
                versionList.length >= 18
                  ? 'bg-accent-orange/15 text-accent-orange'
                  : 'bg-surface-overlay text-text-muted'
              }`}
            >
              {versionList.length}/20
            </span>
          )}
          {versionList.length >= 10 && (
            <button
              onClick={async () => {
                if (
                  !globalThis.confirm(
                    `Keep only the 5 most recent versions? ${versionList.length - 5} older version(s) will be permanently deleted.`
                  )
                )
                  return
                await pruneVersions(workflowId, 5)
              }}
              title="Delete old versions, keep 5 most recent"
              className="flex items-center gap-1 text-2xs px-1.5 py-0.5 rounded-md text-accent-orange hover:bg-accent-orange/10 border border-accent-orange/20 transition-all"
            >
              <Scissors size={9} />
              Prune
            </button>
          )}
        </div>
        <button
          onClick={onClose}
          className="w-6 h-6 flex items-center justify-center rounded-lg hover:bg-surface-overlay text-text-muted transition-colors"
        >
          <X size={13} />
        </button>
      </div>

      {/* Timeline */}
      <div className="flex-1 overflow-y-auto">
        {versionList.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-32 px-4 text-center gap-2">
            <Clock size={20} className="text-text-muted opacity-40" />
            <p className="text-xs text-text-muted">No versions saved yet</p>
            <p className="text-2xs text-text-muted opacity-70">
              Versions are created when you save
            </p>
          </div>
        ) : (
          <div className="py-3">
            {versionList.map((v, idx) => {
              const isCurrent = v.version === workflow?.currentVersion
              return (
                <div key={v.id} className="relative">
                  {idx < versionList.length - 1 && (
                    <div className="absolute left-[27px] top-6 bottom-0 w-px bg-border-subtle z-0" />
                  )}
                  <div className="flex items-start gap-3 px-4 py-2.5 group hover:bg-surface-overlay transition-colors relative z-10">
                    <div
                      className={clsx(
                        'w-3 h-3 rounded-full shrink-0 mt-1 border-2 transition-all',
                        isCurrent
                          ? 'bg-accent-blue border-accent-blue shadow-sm shadow-accent-blue/40'
                          : 'bg-surface-sunken border-border-default'
                      )}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-text-primary">
                            v{v.version}
                          </span>
                          {isCurrent && (
                            <span className="text-2xs font-medium px-1.5 rounded-full bg-accent-blue/15 text-accent-blue leading-[1.8]">
                              CURRENT
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-all">
                          {/* E2.4: Diff button */}
                          {idx < versionList.length - 1 &&
                            (v.snapshot as any)?.steps?.length !== undefined && (
                              <button
                                onClick={() => {
                                  const prevVersion = versionList[idx + 1]
                                  setDiffPanel({
                                    fromVersion: prevVersion?.version ?? v.version - 1,
                                    toVersion: v.version,
                                    prevText: stepsToText(
                                      (prevVersion?.snapshot as any)?.steps ?? []
                                    ),
                                    currentText: stepsToText((v.snapshot as any).steps ?? []),
                                  })
                                }}
                                title="Show diff vs previous version"
                                className="flex items-center gap-1 text-2xs px-1.5 py-0.5 rounded-md transition-all text-text-muted hover:bg-surface-overlay hover:text-text-secondary"
                              >
                                <GitBranch size={9} />
                                Diff
                              </button>
                            )}
                          {!isCurrent && (
                            <button
                              onClick={() => handleRestore(v.version)}
                              className="flex items-center gap-1 text-2xs px-1.5 py-0.5 rounded-md text-accent-blue hover:bg-accent-blue/10 transition-all"
                            >
                              <RotateCcw size={10} />
                              Restore
                            </button>
                          )}
                        </div>
                      </div>
                      <p className="text-2xs text-text-muted mt-0.5">
                        {new Date(v.createdAt).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </p>
                      {(v.snapshot as any)?.steps?.length !== undefined && (
                        <div className="mt-1">
                          <button
                            onClick={() => setExpandedId(expandedId === v.id ? null : v.id)}
                            className="flex items-center gap-1 text-2xs text-text-muted hover:text-text-secondary transition-colors"
                          >
                            {expandedId === v.id ? (
                              <ChevronUp size={9} />
                            ) : (
                              <ChevronDown size={9} />
                            )}
                            {(v.snapshot as any).steps.length} step
                            {(v.snapshot as any).steps.length !== 1 ? 's' : ''}
                          </button>
                          {expandedId === v.id && (
                            <ul className="mt-1 space-y-0.5">
                              {(v.snapshot as any).steps.map((s: any, i: number) => (
                                <li
                                  key={i}
                                  className="flex items-start gap-1 text-2xs text-text-muted font-mono"
                                >
                                  <span className="text-accent-blue shrink-0">{i + 1}.</span>
                                  <span className="truncate">
                                    {s.name ?? s.promptTemplate?.slice(0, 50) ?? 'Step'}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
