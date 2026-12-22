/**
 * Unit tests for main/native-agent-ipc-handlers.ts
 *
 * Captures ipcMain.handle() registrations and invokes handlers directly,
 * mocking naeManager, db, and mainWindow.
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))

const mockShell = {
  openPath: jest.fn().mockResolvedValue(''),
  showItemInFolder: jest.fn(),
}
jest.mock('electron', () => ({
  app: {
    getPath: jest.fn().mockReturnValue('/tmp'),
    getAppPath: jest.fn().mockReturnValue('/tmp/app'),
    on: jest.fn(),
  },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  shell: mockShell,
}))

jest.mock('@electron-toolkit/utils', () => ({ is: { dev: true } }))

const mockFsExistsSync = jest.fn().mockReturnValue(false)
const mockFsReadFileSync = jest.fn().mockReturnValue('{}')
const mockFsPromisesReadFile = jest.fn().mockResolvedValue(Buffer.from('file-bytes'))
jest.mock('node:fs', () => ({
  existsSync: mockFsExistsSync,
  readFileSync: mockFsReadFileSync,
  promises: { readFile: mockFsPromisesReadFile },
}))

const mockChildProcessSpawn = jest.fn()
jest.mock('node:child_process', () => ({ spawn: mockChildProcessSpawn }))

jest.mock('../../../main/document-parser', () => ({
  buildContextString: jest.fn().mockReturnValue('doc context'),
}))

const mockCheckContextBudget = jest.fn().mockReturnValue({
  fitsWithoutReduction: true,
  documentContext: undefined,
  workflowPrevOutput: undefined,
  conversationHistory: [],
  budget: {
    modelLimit: 128_000,
    effectiveLimit: 108_800,
    outputReserve: 16_384,
    systemPromptTokens: 0,
    queryTokens: 10,
    documentTokens: 0,
    workflowTokens: 0,
    historyTokens: 0,
    totalEstimated: 10,
    available: 108_790,
  },
  warning: undefined,
  chunkReferences: [],
})
const mockGetOllamaModelContextLimit = jest.fn().mockResolvedValue(8192)
jest.mock('../../../main/context-budget-gate', () => ({
  checkContextBudget: (...args: unknown[]) => mockCheckContextBudget(...args),
  getOllamaModelContextLimit: (...args: unknown[]) => mockGetOllamaModelContextLimit(...args),
}))

import { setupNativeAgentIpcHandlers } from '../../../main/native-agent-ipc-handlers'
import { IPC } from '../../../shared/constants'

// ─── Mock objects ─────────────────────────────────────────────────────────────

const mockNaeManager = {
  sendQuery: jest.fn(),
  cancelQuery: jest.fn(),
  getStatus: jest.fn().mockReturnValue({ running: false, latency: 0 }),
  reinitialize: jest.fn().mockResolvedValue(undefined),
  resetSession: jest.fn(),
  setWorkflowStepCallback: jest.fn(),
  resolveFileId: jest.fn().mockReturnValue(undefined),
}

const mockDb = {
  getSessionWorkflow: jest.fn().mockReturnValue(null),
  getWorkflow: jest.fn().mockReturnValue(null),
  resetWorkflowSession: jest.fn(),
  advanceWorkflowStep: jest.fn(),
  updateWorkflowSessionStatus: jest.fn(),
  getSessionDocuments: jest.fn().mockReturnValue([]),
  getSessionMcpServers: jest.fn().mockReturnValue([]),
  listMcpServers: jest.fn().mockReturnValue([]),
  getSessionSkill: jest.fn().mockReturnValue(null),
  listMessages: jest.fn().mockReturnValue([]),
  getSettings: jest.fn().mockReturnValue({ nae: { modelId: 'gpt-4o', provider: 'openai' } }),
  getTaskState: jest.fn().mockReturnValue(null),
  saveTaskState: jest.fn(),
  getConversationSummary: jest.fn().mockReturnValue(null),
  saveConversationSummary: jest.fn(),
  deleteConversationSummary: jest.fn(),
}

const mockWindow = {
  webContents: { send: jest.fn() },
} as any

const mockIpcMain = {
  handle: jest.fn(),
  on: jest.fn(),
}

// ─── Handler capture ──────────────────────────────────────────────────────────

const handlers: Map<string, (...args: any[]) => Promise<any>> = new Map()

function call(channel: string, args?: unknown) {
  const h = handlers.get(channel)
  if (!h) throw new Error(`No handler registered for: ${channel}`)
  return h({ sender: {} }, args)
}

beforeEach(() => {
  jest.clearAllMocks()
  handlers.clear()
  mockIpcMain.handle.mockImplementation((ch: string, fn: (...args: any[]) => any) => {
    handlers.set(ch, fn)
  })
  setupNativeAgentIpcHandlers(mockIpcMain as any, mockNaeManager as any, mockDb as any, mockWindow)
})

// ─── NAE simple channels ──────────────────────────────────────────────────────

describe('native-agent-ipc-handlers — cancel', () => {
  it('NAE_CANCEL cancels query and returns ok', async () => {
    const result = await call(IPC.NAE_CANCEL, { queryId: 'q1' })
    expect(result.ok).toBe(true)
    expect(mockNaeManager.cancelQuery).toHaveBeenCalledWith('q1')
  })
})

describe('native-agent-ipc-handlers — status', () => {
  it('NAE_STATUS returns manager status', async () => {
    const status = { running: true, latency: 42 }
    mockNaeManager.getStatus.mockReturnValue(status)
    const result = await call(IPC.NAE_STATUS)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(status)
  })
})

describe('native-agent-ipc-handlers — restart', () => {
  it('NAE_RESTART reinitializes manager and returns ok', async () => {
    const result = await call(IPC.NAE_RESTART)
    expect(result.ok).toBe(true)
    expect(mockNaeManager.reinitialize).toHaveBeenCalled()
  })
})

describe('native-agent-ipc-handlers — set-mode', () => {
  it('NAE_SET_MODE logs and returns ok without error', async () => {
    const result = await call(IPC.NAE_SET_MODE, { mode: 'multi' })
    expect(result.ok).toBe(true)
  })
})

describe('native-agent-ipc-handlers — reset-session', () => {
  it('NAE_RESET_SESSION calls resetSession and returns ok', async () => {
    const result = await call(IPC.NAE_RESET_SESSION, { sessionId: 's1' })
    expect(result.ok).toBe(true)
    expect(mockNaeManager.resetSession).toHaveBeenCalledWith('s1')
  })
})

// ─── NAE query — simple path (no workflow) ────────────────────────────────────

describe('native-agent-ipc-handlers — NAE_QUERY (no workflow)', () => {
  it('sends query to naeManager with minimal context', async () => {
    const result = await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hello' })
    expect(result.ok).toBe(true)
    expect(mockNaeManager.sendQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        query: 'hello',
      })
    )
  })

  it('uses explicit context when provided', async () => {
    await call(IPC.NAE_QUERY, {
      sessionId: 's1',
      query: 'hi',
      context: 'explicit ctx',
    })
    expect(mockNaeManager.sendQuery).toHaveBeenCalledWith(
      expect.objectContaining({ context: 'explicit ctx' })
    )
  })

  it('builds doc context from active session documents', async () => {
    mockDb.getSessionDocuments.mockReturnValue([
      {
        document: {
          id: 'd1',
          parseStatus: 'done',
          filename: 'f.txt',
          content: 'hello',
          filePath: '/f.txt',
        },
        isActive: true,
      },
    ])
    mockCheckContextBudget.mockReturnValueOnce({
      fitsWithoutReduction: true,
      documentContext: 'doc context',
      workflowPrevOutput: undefined,
      conversationHistory: [],
      budget: {
        modelLimit: 128_000,
        effectiveLimit: 108_800,
        outputReserve: 16_384,
        systemPromptTokens: 0,
        queryTokens: 10,
        documentTokens: 100,
        workflowTokens: 0,
        historyTokens: 0,
        totalEstimated: 110,
        available: 108_690,
      },
      chunkReferences: [],
    })
    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hi' })
    expect(mockCheckContextBudget).toHaveBeenCalled()
  })

  it('includes active MCP servers', async () => {
    mockDb.getSessionMcpServers.mockReturnValue([
      { server: { id: 'srv1', isGlobal: false, isEnabled: true }, isActive: true },
    ])
    mockDb.listMcpServers.mockReturnValue([
      { id: 'srv1', isGlobal: false, isEnabled: true },
      { id: 'srv2', isGlobal: true, isEnabled: true },
    ])
    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hi' })
    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.mcpServers).toBeTruthy()
    expect(call1.mcpServers.length).toBeGreaterThan(0)
  })

  it('includes skill instructions when session has a skill', async () => {
    mockDb.getSessionSkill.mockReturnValue({ instructions: 'be helpful', modelOverrides: null })
    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hi' })
    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.skillInstructions).toBe('be helpful')
  })

  it('includes prior messages from DB', async () => {
    mockDb.listMessages.mockReturnValue([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ])
    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hi' })
    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.priorMessages).toBeTruthy()
  })

  it('uses provided queryId instead of generating one', async () => {
    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hi', queryId: 'custom-q1' })
    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.queryId).toBe('custom-q1')
  })

  it('wraps thrown errors and returns fail result', async () => {
    mockNaeManager.sendQuery.mockImplementationOnce(() => {
      throw new Error('NAE crash')
    })
    const result = await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hi' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/NAE crash/)
  })
})

// ─── NAE_QUERY — CSV / large-doc path injection ───────────────────────────────

describe('native-agent-ipc-handlers — NAE_QUERY large document (CSV) handling', () => {
  it('passes CSV file path via documentPaths and excludes it from context string', async () => {
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          id: 'd1',
          parseStatus: 'done',
          filename: 'sales.csv',
          content: 'col1,col2',
          mimeType: 'text/csv',
          filePath: '/uploads/sales.csv',
        },
      },
    ])
    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'analyze' })

    // buildContextString should NOT have been called — CSV is excluded from inline context
    const { buildContextString } = require('../../../main/document-parser')
    expect(buildContextString).not.toHaveBeenCalled()

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    // documentPaths must include the CSV path (all active docs get paths injected)
    expect(call1.documentPaths).toContain('/uploads/sales.csv')
    // context should remain undefined (no inline text docs)
    expect(call1.context).toBeUndefined()
  })

  it('includes CSV paths in documentPaths but NOT in context string even when mixed with text docs', async () => {
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          id: 'd1',
          parseStatus: 'done',
          filename: 'notes.txt',
          content: 'hello',
          mimeType: 'text/plain',
          filePath: '/uploads/notes.txt',
        },
      },
      {
        isActive: true,
        document: {
          id: 'd2',
          parseStatus: 'done',
          filename: 'data.csv',
          content: 'a,b',
          mimeType: 'text/csv',
          filePath: '/uploads/data.csv',
        },
      },
    ])
    mockCheckContextBudget.mockReturnValueOnce({
      fitsWithoutReduction: true,
      documentContext: 'notes context',
      workflowPrevOutput: undefined,
      conversationHistory: [],
      budget: {
        modelLimit: 128_000,
        effectiveLimit: 108_800,
        outputReserve: 16_384,
        systemPromptTokens: 0,
        queryTokens: 10,
        documentTokens: 100,
        workflowTokens: 0,
        historyTokens: 0,
        totalEstimated: 110,
        available: 108_690,
      },
      chunkReferences: [],
    })

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'mixed' })

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    // checkContextBudget should only receive non-CSV docs
    const budgetCall = mockCheckContextBudget.mock.calls[0][0]
    const csvInBudget = budgetCall.documents.some((d: any) => d.filename === 'data.csv')
    expect(csvInBudget).toBe(false)
    // CSV path must still be in documentPaths
    expect(call1.documentPaths).toContain('/uploads/data.csv')
    // Non-CSV context string is still built
    expect(call1.context).toBe('notes context')
  })

  it('passes all active doc paths in documentPaths regardless of type', async () => {
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          id: 'd1',
          parseStatus: 'done',
          filename: 'file.pdf',
          content: 'text',
          mimeType: 'application/pdf',
          filePath: '/uploads/file.pdf',
        },
      },
      {
        isActive: true,
        document: {
          id: 'd2',
          parseStatus: 'done',
          filename: 'data.csv',
          content: 'a,b',
          mimeType: 'text/csv',
          filePath: '/uploads/data.csv',
        },
      },
    ])

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'both' })

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.documentPaths).toContain('/uploads/file.pdf')
    expect(call1.documentPaths).toContain('/uploads/data.csv')
  })

  it('omits documentPaths when no active document has a filePath', async () => {
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          id: 'd1',
          parseStatus: 'done',
          filename: 'data.csv',
          content: '',
          mimeType: 'text/csv',
          filePath: null,
        },
      },
    ])

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'no path' })

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.documentPaths).toBeUndefined()
  })
})

// ─── NAE query — workflow idle path ──────────────────────────────────────────

describe('native-agent-ipc-handlers — NAE_QUERY (workflow idle)', () => {
  it('sends query with workflow step when workflow is idle', async () => {
    const sw = { status: 'idle', workflowId: 'wf1', currentStep: 0 }
    const wf = {
      id: 'wf1',
      steps: [
        {
          id: 'step1',
          stepOrder: 0,
          name: 'Step 1',
          promptTemplate: '{{input}}',
          outputFormat: 'text',
          stepType: 'ai',
        },
      ],
    }
    mockDb.getSessionWorkflow.mockReturnValue(sw)
    mockDb.getWorkflow.mockReturnValue(wf)
    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'start' })
    expect(mockDb.updateWorkflowSessionStatus).toHaveBeenCalledWith('s1', 'running')
    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.workflowStep).toBeTruthy()
    expect(call1.workflowStep.name).toBe('Step 1')
  })
})

// ─── NAE query — restartWorkflow ──────────────────────────────────────────────

describe('native-agent-ipc-handlers — NAE_QUERY restartWorkflow', () => {
  it('resets workflow session before processing when restartWorkflow=true', async () => {
    const sw = { status: 'running', workflowId: 'wf1', currentStep: 1 }
    mockDb.getSessionWorkflow.mockReturnValue(sw)
    mockDb.getWorkflow.mockReturnValue({ id: 'wf1', steps: [] })
    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'restart', restartWorkflow: true })
    expect(mockDb.resetWorkflowSession).toHaveBeenCalledWith('s1')
    expect(mockNaeManager.resetSession).toHaveBeenCalledWith('s1')
  })
})

// ─── setWorkflowStepCallback registration ─────────────────────────────────────

describe('native-agent-ipc-handlers — workflow step callback', () => {
  it('registers setWorkflowStepCallback on naeManager', () => {
    expect(mockNaeManager.setWorkflowStepCallback).toHaveBeenCalledWith(expect.any(Function))
  })

  it('callback emits EVT_WORKFLOW_COMPLETE when workflow is completed', () => {
    const cb = mockNaeManager.setWorkflowStepCallback.mock.calls[0][0]
    mockDb.getSessionWorkflow.mockReturnValue({ workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [{ id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' }],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({ status: 'completed', workflowId: 'wf1' })
    cb({ sessionId: 's1', queryId: 'q1', stepId: 'step1', stepOrder: 0, output: 'done' })
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_WORKFLOW_COMPLETE,
      expect.objectContaining({ sessionId: 's1' })
    )
  })

  it('callback auto-advances to next step when not completed', () => {
    const cb = mockNaeManager.setWorkflowStepCallback.mock.calls[0][0]
    mockDb.getSessionWorkflow.mockReturnValue({ workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' },
        {
          id: 'step2',
          stepOrder: 1,
          name: 'S2',
          promptTemplate: '{{prev_output}}',
          outputFormat: 'text',
          stepType: 'ai',
        },
      ],
    })
    // First call for current step lookup, second for next step lookup
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    cb({ sessionId: 's1', queryId: 'q1', stepId: 'step1', stepOrder: 0, output: 'step1 result' })
    expect(mockNaeManager.sendQuery).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1' })
    )
  })

  it('callback emits human_review event and does not auto-advance', () => {
    const cb = mockNaeManager.setWorkflowStepCallback.mock.calls[0][0]
    mockDb.getSessionWorkflow.mockReturnValue({ workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' },
        {
          id: 'review',
          stepOrder: 1,
          name: 'Review',
          stepType: 'human_review',
          promptTemplate: '{{prev_output}}',
        },
      ],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    cb({ sessionId: 's1', queryId: 'q1', stepId: 'step1', stepOrder: 0, output: 'result' })
    expect(mockDb.updateWorkflowSessionStatus).toHaveBeenCalledWith('s1', 'paused')
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_WORKFLOW_HUMAN_REVIEW,
      expect.objectContaining({ sessionId: 's1' })
    )
    expect(mockNaeManager.sendQuery).not.toHaveBeenCalled()
  })

  it('callback with no session accumulator logs warning and still advances', () => {
    const cb = mockNaeManager.setWorkflowStepCallback.mock.calls[0][0]
    mockDb.getSessionWorkflow.mockReturnValue({ workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' },
        {
          id: 'step2',
          stepOrder: 1,
          name: 'S2',
          promptTemplate: '{{prev_output}}',
          outputFormat: 'text',
          stepType: 'ai',
        },
      ],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    // Don't set up an accumulator — simulates session data missing
    cb({ sessionId: 'no-acc-session', queryId: 'q1', stepId: 'step1', stepOrder: 0, output: 'out' })
    expect(mockNaeManager.sendQuery).toHaveBeenCalled()
  })

  it('callback with null advanceWorkflowStep emits complete', () => {
    const cb = mockNaeManager.setWorkflowStepCallback.mock.calls[0][0]
    mockDb.getSessionWorkflow.mockReturnValue({ workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [{ id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' }],
    })
    mockDb.advanceWorkflowStep.mockReturnValue(null)
    cb({ sessionId: 's-null', queryId: 'q1', stepId: 'step1', stepOrder: 0, output: 'done' })
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_WORKFLOW_COMPLETE,
      expect.objectContaining({ sessionId: 's-null' })
    )
  })

  it('callback with no nextStep returns early without sending', () => {
    const cb = mockNaeManager.setWorkflowStepCallback.mock.calls[0][0]
    mockDb.getSessionWorkflow.mockReturnValue({ workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow
      .mockReturnValueOnce({
        id: 'wf1',
        steps: [{ id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' }],
      })
      .mockReturnValueOnce({ id: 'wf1', steps: [] }) // no step at currentStep=1
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    cb({ sessionId: 's-no-step', queryId: 'q1', stepId: 'step1', stepOrder: 0, output: 'done' })
    expect(mockNaeManager.sendQuery).not.toHaveBeenCalled()
  })
})

// ─── NAE_QUERY paused workflow (human review submission) ─────────────────────

describe('native-agent-ipc-handlers — NAE_QUERY paused workflow', () => {
  it('handles human review submission and completes workflow if next advance returns completed', async () => {
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'paused',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' },
        {
          id: 'review',
          stepOrder: 1,
          name: 'Review',
          stepType: 'human_review',
          promptTemplate: 'Review this',
        },
      ],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({ status: 'completed', workflowId: 'wf1' })

    const result = await call(IPC.NAE_QUERY, {
      sessionId: 's-hr',
      query: 'approved',
    })
    expect(result.ok).toBe(true)
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_WORKFLOW_COMPLETE,
      expect.objectContaining({ sessionId: 's-hr' })
    )
    expect(mockNaeManager.sendQuery).not.toHaveBeenCalled()
  })

  it('handles human review submission and sends next query when workflow continues', async () => {
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'paused',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getWorkflow
      .mockReturnValueOnce({
        id: 'wf1',
        steps: [
          { id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' },
          {
            id: 'review',
            stepOrder: 1,
            name: 'Review',
            stepType: 'human_review',
            promptTemplate: 'Review: {{prev_output}}',
          },
        ],
      })
      .mockReturnValueOnce({
        id: 'wf1',
        steps: [
          {
            id: 'step2',
            stepOrder: 2,
            name: 'Final',
            stepType: 'ai',
            promptTemplate: '{{prev_output}}',
            outputFormat: 'text',
          },
        ],
      })
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 2,
    })
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          filename: 'doc.txt',
          content: 'content',
          parseStatus: 'done',
          filePath: '/tmp/doc.txt',
        },
      },
    ])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue({ instructions: 'be helpful', modelOverrides: {} })

    const result = await call(IPC.NAE_QUERY, {
      sessionId: 's-hr2',
      query: 'approved — looks great',
    })
    expect(result.ok).toBe(true)
    expect(mockNaeManager.sendQuery).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's-hr2' })
    )
  })

  it('returns ok early when no nextStep found after human review', async () => {
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'paused',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getWorkflow
      .mockReturnValueOnce({
        id: 'wf1',
        steps: [
          {
            id: 'review',
            stepOrder: 1,
            name: 'Review',
            stepType: 'human_review',
            promptTemplate: 'Review',
          },
        ],
      })
      .mockReturnValueOnce({ id: 'wf1', steps: [] }) // no steps for currentStep=2
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 2,
    })

    const result = await call(IPC.NAE_QUERY, { sessionId: 's-no-next', query: 'ok' })
    expect(result.ok).toBe(true)
    expect(mockNaeManager.sendQuery).not.toHaveBeenCalled()
  })
})

// ─── NAE_QUERY running workflow re-initialized accumulator ───────────────────

describe('native-agent-ipc-handlers — NAE_QUERY running workflow without accumulator', () => {
  it('re-initializes accumulator when workflow is running but no session data exists', async () => {
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        {
          id: 'step2',
          stepOrder: 1,
          name: 'S2',
          promptTemplate: '{{prev_output}}',
          outputFormat: 'text',
          stepType: 'ai',
        },
      ],
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.listMessages.mockReturnValue([])

    const result = await call(IPC.NAE_QUERY, { sessionId: 's-running', query: 'step2 prompt' })
    expect(result.ok).toBe(true)
    expect(mockNaeManager.sendQuery).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's-running' })
    )
  })
})

// ─── MCP server dedup in NAE_QUERY (non-workflow) ─────────────────────────────

describe('native-agent-ipc-handlers — MCP server deduplication in NAE_QUERY', () => {
  it('deduplicates session servers already covered by global servers', async () => {
    // srv1 is both global AND in the session → should only appear once
    mockDb.getSessionMcpServers.mockReturnValue([
      { server: { id: 'srv1', isGlobal: true, isEnabled: true }, isActive: true },
    ])
    mockDb.listMcpServers.mockReturnValue([
      { id: 'srv1', isGlobal: true, isEnabled: true },
      { id: 'srv2', isGlobal: false, isEnabled: true },
    ])

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hi' })
    const sentServers = mockNaeManager.sendQuery.mock.calls[0][0].mcpServers ?? []
    const srv1Count = sentServers.filter((s: { id: string }) => s.id === 'srv1').length
    expect(srv1Count).toBe(1)
  })

  it('excludes disabled servers', async () => {
    mockDb.getSessionMcpServers.mockReturnValue([
      { server: { id: 'srv-disabled', isGlobal: false, isEnabled: false }, isActive: true },
    ])
    mockDb.listMcpServers.mockReturnValue([
      { id: 'srv-disabled', isGlobal: false, isEnabled: false },
    ])

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hi' })
    const sentServers = mockNaeManager.sendQuery.mock.calls[0][0].mcpServers ?? []
    expect(sentServers.some((s: { id: string }) => s.id === 'srv-disabled')).toBe(false)
  })
})

// ─── workflow step callback: originalPrompt and doc context paths ─────────────

describe('native-agent-ipc-handlers — workflow step callback doc context and originalPrompt', () => {
  it('builds doc context for auto-advance when active parsed documents exist', () => {
    const cb = mockNaeManager.setWorkflowStepCallback.mock.calls[0][0]
    mockDb.getSessionWorkflow.mockReturnValue({ workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' },
        {
          id: 'step2',
          stepOrder: 1,
          name: 'S2',
          promptTemplate: '{{prev_output}}',
          outputFormat: 'text',
          stepType: 'ai',
        },
      ],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    // Active document with parsed content
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          id: 'd1',
          parseStatus: 'done',
          filename: 'report.txt',
          content: 'Q1 results are strong',
          filePath: '/tmp/report.txt',
        },
      },
    ])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)

    cb({ sessionId: 's1', queryId: 'q1', stepId: 'step1', stepOrder: 0, output: 'step1 output' })

    // checkContextBudget should have been called with the non-CSV docs
    expect(mockCheckContextBudget).toHaveBeenCalledWith(
      expect.objectContaining({
        documents: expect.arrayContaining([expect.objectContaining({ filename: 'report.txt' })]),
      })
    )
    expect(mockNaeManager.sendQuery).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1' })
    )
  })

  it('uses output slice as originalPrompt when sessionData has no originalPrompt', () => {
    const cb = mockNaeManager.setWorkflowStepCallback.mock.calls[0][0]
    mockDb.getSessionWorkflow.mockReturnValue({ workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step1', stepOrder: 0, name: 'S1', stepType: 'ai' },
        {
          id: 'step2',
          stepOrder: 1,
          name: 'S2',
          promptTemplate: '{{input}}',
          outputFormat: 'text',
          stepType: 'ai',
        },
      ],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)

    const longOutput = 'x'.repeat(300)
    cb({ sessionId: 's-noacc', queryId: 'qx', stepId: 'step1', stepOrder: 0, output: longOutput })

    // originalPrompt should be clamped to first 200 chars of output
    expect(mockNaeManager.sendQuery).toHaveBeenCalledWith(
      expect.objectContaining({ query: longOutput.slice(0, 200) })
    )
  })
})

// ─── human_review continuation: MCP server dedup ─────────────────────────────

describe('native-agent-ipc-handlers — human review continuation MCP dedup', () => {
  it('deduplicates global+session servers when resuming after human_review', async () => {
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'paused',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getWorkflow
      .mockReturnValueOnce({
        id: 'wf1',
        steps: [
          {
            id: 'review',
            stepOrder: 1,
            name: 'Review',
            stepType: 'human_review',
            promptTemplate: 'Review: {{prev_output}}',
          },
        ],
      })
      .mockReturnValueOnce({
        id: 'wf1',
        steps: [
          {
            id: 'step2',
            stepOrder: 2,
            name: 'Final',
            stepType: 'ai',
            promptTemplate: '{{prev_output}}',
            outputFormat: 'text',
          },
        ],
      })
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 2,
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    // srv-global is both global and in session links → dedup to 1
    mockDb.getSessionMcpServers.mockReturnValue([
      { server: { id: 'srv-global', isGlobal: true, isEnabled: true }, isActive: true },
    ])
    mockDb.listMcpServers.mockReturnValue([{ id: 'srv-global', isGlobal: true, isEnabled: true }])
    mockDb.getSessionSkill.mockReturnValue(null)

    const result = await call(IPC.NAE_QUERY, {
      sessionId: 's-hr-mcp',
      query: 'approved',
    })
    expect(result.ok).toBe(true)
    const sentServers = mockNaeManager.sendQuery.mock.calls[0][0].mcpServers ?? []
    expect(sentServers.filter((s: { id: string }) => s.id === 'srv-global').length).toBe(1)
  })
})

// ─── Helper: fake child process for runPython ─────────────────────────────────

import { EventEmitter } from 'events'

class FakeChildProc extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  kill = jest.fn()
}

function makePythonProc(
  exitCode: number,
  stdoutData = '',
  stderrData = '',
  emitError?: Error
): FakeChildProc {
  const proc = new FakeChildProc()
  // Defer events so listeners are attached before they fire
  setImmediate(() => {
    if (emitError) {
      proc.emit('error', emitError)
    } else {
      if (stdoutData) proc.stdout.emit('data', Buffer.from(stdoutData))
      if (stderrData) proc.stderr.emit('data', Buffer.from(stderrData))
      proc.emit('close', exitCode)
    }
  })
  return proc
}

// ─── NAE_READ_FILE ────────────────────────────────────────────────────────────

describe('native-agent-ipc-handlers — NAE_READ_FILE', () => {
  it('returns fail when fileId cannot be resolved', async () => {
    mockNaeManager.resolveFileId.mockReturnValue(undefined)
    const result = await call(IPC.NAE_READ_FILE, { fileId: 'nonexistent' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not found|expired/i)
  })

  it('returns base64 file content when fileId resolves', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/output.csv')
    mockFsPromisesReadFile.mockResolvedValue(Buffer.from('col1,col2\n1,2'))
    const result = await call(IPC.NAE_READ_FILE, { fileId: 'valid-id' })
    expect(result.ok).toBe(true)
    expect(result.data.data).toBe(Buffer.from('col1,col2\n1,2').toString('base64'))
  })
})

// ─── NAE_OPEN_FILE ────────────────────────────────────────────────────────────

describe('native-agent-ipc-handlers — NAE_OPEN_FILE', () => {
  it('returns fail when fileId cannot be resolved', async () => {
    mockNaeManager.resolveFileId.mockReturnValue(undefined)
    const result = await call(IPC.NAE_OPEN_FILE, { fileId: 'bad-id' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not found|expired/i)
  })

  it('reveals reveal-only extensions in folder instead of opening', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/model.pkl')
    const result = await call(IPC.NAE_OPEN_FILE, { fileId: 'pkl-id' })
    expect(result.ok).toBe(true)
    expect(mockShell.showItemInFolder).toHaveBeenCalledWith('/tmp/model.pkl')
    expect(mockShell.openPath).not.toHaveBeenCalled()
  })

  it('calls openPath for normal extensions and succeeds', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/report.pdf')
    mockShell.openPath.mockResolvedValue('')
    const result = await call(IPC.NAE_OPEN_FILE, { fileId: 'pdf-id' })
    expect(result.ok).toBe(true)
    expect(mockShell.openPath).toHaveBeenCalledWith('/tmp/report.pdf')
    expect(mockShell.showItemInFolder).not.toHaveBeenCalled()
  })

  it('reveals in folder when openPath returns an error message', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/report.html')
    mockShell.openPath.mockResolvedValue('Failed to open')
    const result = await call(IPC.NAE_OPEN_FILE, { fileId: 'html-id' })
    expect(result.ok).toBe(true)
    expect(mockShell.showItemInFolder).toHaveBeenCalledWith('/tmp/report.html')
  })

  it('also reveals joblib files in folder (another reveal-only extension)', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/pipeline.joblib')
    const result = await call(IPC.NAE_OPEN_FILE, { fileId: 'joblib-id' })
    expect(result.ok).toBe(true)
    expect(mockShell.showItemInFolder).toHaveBeenCalledWith('/tmp/pipeline.joblib')
  })
})

// ─── NAE_PPTX_SLIDES ─────────────────────────────────────────────────────────

describe('native-agent-ipc-handlers — NAE_PPTX_SLIDES', () => {
  it('returns fail when fileId cannot be resolved', async () => {
    mockNaeManager.resolveFileId.mockReturnValue(undefined)
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'nonexistent' })
    expect(result.ok).toBe(false)
  })

  it('fast-path: returns slides when slides.json exists and is valid', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/deck.pptx')
    const slides = [
      { index: 0, svg: '<svg/>' },
      { index: 1, svg: '<svg/>' },
    ]
    mockFsExistsSync.mockReturnValue(true)
    mockFsReadFileSync.mockReturnValue(JSON.stringify({ slides }))
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'pptx-id' })
    expect(result.ok).toBe(true)
    expect(result.data.slides).toEqual(slides)
  })

  it('fast-path: falls through to Python when slides.json has no slides key', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/deck.pptx')
    mockFsExistsSync.mockReturnValue(true)
    mockFsReadFileSync.mockReturnValue(JSON.stringify({ other: true }))
    const slides = [{ index: 0, svg: '<svg/>' }]
    const proc = makePythonProc(0, JSON.stringify({ slides }))
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'pptx-noslides' })
    expect(result.ok).toBe(true)
    expect(result.data.slides).toEqual(slides)
  })

  it('fast-path: falls through to Python when slides.json is corrupt JSON', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/deck.pptx')
    mockFsExistsSync.mockReturnValue(true)
    mockFsReadFileSync.mockReturnValue('NOT JSON!!!')
    const slides = [{ index: 0, svg: '<svg/>' }]
    const proc = makePythonProc(0, JSON.stringify({ slides }))
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'pptx-corrupt' })
    expect(result.ok).toBe(true)
    expect(result.data.slides).toEqual(slides)
  })

  it('Python path: returns fail when spawn exits with non-zero code', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/deck.pptx')
    mockFsExistsSync.mockReturnValue(false)
    const proc = makePythonProc(1, '', 'ImportError: no module')
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'pptx-err' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/exited with code 1/)
  })

  it('Python path: returns fail when stdout is invalid JSON', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/deck.pptx')
    mockFsExistsSync.mockReturnValue(false)
    const proc = makePythonProc(0, 'not-json')
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'pptx-bad-json' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/invalid JSON/)
  })

  it('Python path: returns fail when result contains error field', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/deck.pptx')
    mockFsExistsSync.mockReturnValue(false)
    const proc = makePythonProc(0, JSON.stringify({ error: 'render failed' }))
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'pptx-render-err' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('render failed')
  })

  it('Python path: returns fail when runPython rejects (e.g. spawn error)', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/deck.pptx')
    mockFsExistsSync.mockReturnValue(false)
    const proc = makePythonProc(0, '', '', new Error('spawn ENOENT'))
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'pptx-spawn-err' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/spawn ENOENT/)
  })

  it('Python path: returns slides array when Python succeeds', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/deck.pptx')
    mockFsExistsSync.mockReturnValue(false)
    const slides = [
      { index: 0, svg: '<svg>slide1</svg>' },
      { index: 1, svg: '<svg>slide2</svg>' },
    ]
    const proc = makePythonProc(0, JSON.stringify({ slides }))
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_PPTX_SLIDES, { fileId: 'pptx-ok' })
    expect(result.ok).toBe(true)
    expect(result.data.slides).toEqual(slides)
  })
})

// ─── NAE_XLSX_HTML ────────────────────────────────────────────────────────────

describe('native-agent-ipc-handlers — NAE_XLSX_HTML', () => {
  it('returns fail when fileId cannot be resolved', async () => {
    mockNaeManager.resolveFileId.mockReturnValue(undefined)
    const result = await call(IPC.NAE_XLSX_HTML, { fileId: 'bad' })
    expect(result.ok).toBe(false)
  })

  it('fast-path: returns HTML sheet when preview.html exists', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/data.xlsx')
    mockFsExistsSync.mockReturnValue(true)
    mockFsReadFileSync.mockReturnValue('<table><tr><td>A1</td></tr></table>')
    const result = await call(IPC.NAE_XLSX_HTML, { fileId: 'xlsx-fast' })
    expect(result.ok).toBe(true)
    expect(result.data.sheets).toHaveLength(1)
    expect(result.data.sheets[0].name).toBe('Preview')
    expect(result.data.sheets[0].html).toContain('A1')
  })

  it('Python path: returns sheets when Python succeeds', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/data.xlsx')
    mockFsExistsSync.mockReturnValue(false)
    const sheets = [{ name: 'Sheet1', html: '<table/>' }]
    const proc = makePythonProc(0, JSON.stringify({ sheets }))
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_XLSX_HTML, { fileId: 'xlsx-py' })
    expect(result.ok).toBe(true)
    expect(result.data.sheets).toEqual(sheets)
  })

  it('Python path: returns fail when spawn exits non-zero', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/data.xlsx')
    mockFsExistsSync.mockReturnValue(false)
    const proc = makePythonProc(2, '', 'Error')
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_XLSX_HTML, { fileId: 'xlsx-fail' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/exited with code 2/)
  })

  it('Python path: returns fail when stdout is invalid JSON', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/data.xlsx')
    mockFsExistsSync.mockReturnValue(false)
    const proc = makePythonProc(0, 'INVALID')
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_XLSX_HTML, { fileId: 'xlsx-bad-json' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/invalid JSON/)
  })

  it('Python path: returns fail when result contains error field', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/data.xlsx')
    mockFsExistsSync.mockReturnValue(false)
    const proc = makePythonProc(0, JSON.stringify({ error: 'sheet parse error' }))
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_XLSX_HTML, { fileId: 'xlsx-err' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('sheet parse error')
  })

  it('Python path: returns fail when spawn throws', async () => {
    mockNaeManager.resolveFileId.mockReturnValue('/tmp/data.xlsx')
    mockFsExistsSync.mockReturnValue(false)
    const proc = makePythonProc(0, '', '', new Error('ENOENT'))
    mockChildProcessSpawn.mockReturnValue(proc)
    const result = await call(IPC.NAE_XLSX_HTML, { fileId: 'xlsx-spawn-err' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/ENOENT/)
  })
})

// ─── NAE task state persistence ───────────────────────────────────────────────

describe('native-agent-ipc-handlers — task state persistence', () => {
  it('loads persisted task_state from DB and passes it to sendQuery', async () => {
    const persisted = { task_id: 'task-1', original_goal: 'g', status: 'executing' }
    mockDb.getTaskState.mockReturnValue(persisted)

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'continue' })

    expect(mockDb.getTaskState).toHaveBeenCalledWith('s1')
    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.taskState).toEqual(persisted)
  })

  it('passes undefined taskState when DB has none', async () => {
    mockDb.getTaskState.mockReturnValue(null)

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hello' })

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.taskState).toBeUndefined()
  })

  it('onTaskState callback saves returned task state to DB', async () => {
    mockDb.getTaskState.mockReturnValue(null)

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hello' })

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    const returned = { task_id: 'task-2', original_goal: 'g2', status: 'completed' }
    call1.onTaskState('s1', returned)

    expect(mockDb.saveTaskState).toHaveBeenCalledWith('s1', returned)
  })
})

// ─── NAE conversation summary persistence ────────────────────────────────────

describe('native-agent-ipc-handlers — conversation summary persistence', () => {
  it('loads persisted conversation summary from DB and passes it to sendQuery', async () => {
    const summary = { rollingSummary: 'We were planning a trip.', recentTurnsJson: '[]' }
    mockDb.getConversationSummary.mockReturnValue(summary)

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'continue' })

    expect(mockDb.getConversationSummary).toHaveBeenCalledWith('s1')
    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.conversationSummary).toEqual(summary)
  })

  it('passes undefined conversationSummary when DB has none', async () => {
    mockDb.getConversationSummary.mockReturnValue(null)

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'hello' })

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.conversationSummary).toBeUndefined()
  })

  it('omits priorMessages when a conversation summary exists', async () => {
    mockDb.getConversationSummary.mockReturnValue({
      rollingSummary: 'Previous discussion.',
      recentTurnsJson: '[]',
    })
    mockDb.listMessages.mockReturnValue([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ])

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'continue' })

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.priorMessages).toBeUndefined()
  })

  it('falls back to priorMessages from DB when no conversation summary exists', async () => {
    mockDb.getConversationSummary.mockReturnValue(null)
    mockDb.listMessages.mockReturnValue([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ])

    await call(IPC.NAE_QUERY, { sessionId: 's1', query: 'continue' })

    const call1 = mockNaeManager.sendQuery.mock.calls[0][0]
    expect(call1.priorMessages).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ])
  })
})
