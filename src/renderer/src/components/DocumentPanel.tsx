import { useRef, useCallback, useState } from 'react'
import { motion } from 'framer-motion'
import { Upload, ChevronLeft, ChevronRight, FolderOpen, Layers, Network } from 'lucide-react'
import { useDocumentStore } from '../store/documentStore'
import { useChatStore } from '../store/chatStore'
import { useMcpStore } from '../store/mcpStore'
import { DocumentCard } from './DocumentCard'
import { McpPanel } from './McpPanel'

const ACCEPTED_EXTENSIONS =
  '.pdf,.docx,.txt,.md,.csv,.json,.ts,.js,.py,.rs,.go,.java,.cpp,.c,.yaml,.yml,.toml,.xml,.html,.css'

export function DocumentPanel() {
  const [activeTab, setActiveTab] = useState<'documents' | 'mcp'>('documents')
  const {
    documents,
    sessionDocuments,
    isDocPanelOpen,
    setDocPanelOpen,
    addDocument,
    removeDocument,
    toggleSessionDocument,
  } = useDocumentStore()
  const { currentSessionId, addSession, setCurrentSession } = useChatStore()
  const { sessionLinks } = useMcpStore()

  const fileInputRef = useRef<HTMLInputElement>(null)
  const dropRef = useRef<HTMLDivElement>(null)

  const handleFiles = useCallback(
    async (files: FileList | File[]) => {
      const arr = Array.from(files)
      for (const file of arr) {
        try {
          const result = await window.api.invoke('documents:upload', {
            filePath: window.api.getPathForFile(file),
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            size: file.size,
          })
          if (result.ok) {
            // Switch the upload on for the session it was uploaded in
            let active = false
            if (currentSessionId) {
              try {
                const linked = await window.api.invoke('documents:toggle-session', {
                  documentId: result.data.id,
                  sessionId: currentSessionId,
                  active: true,
                })
                active = linked.ok
              } catch (_) {}
            }
            addDocument(result.data, active)
          }
        } catch (err) {
          console.error('Upload failed', err)
        }
      }
    },
    [addDocument, currentSessionId]
  )

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dropRef.current?.classList.remove('border-accent', 'bg-accent/5')
      if (e.dataTransfer.files.length > 0) {
        handleFiles(e.dataTransfer.files)
      }
    },
    [handleFiles]
  )

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    dropRef.current?.classList.add('border-accent', 'bg-accent/5')
  }

  const handleDragLeave = () => {
    dropRef.current?.classList.remove('border-accent', 'bg-accent/5')
  }

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) handleFiles(e.target.files)
    e.target.value = ''
  }

  const handleRemove = async (docId: string) => {
    try {
      await window.api.invoke('documents:remove', { id: docId })
    } catch (_) {}
    removeDocument(docId)
  }

  const handleToggle = async (docId: string) => {
    let sessionId = currentSessionId
    if (!sessionId) {
      // Session not yet created (Cmd+N new chat) — create one on demand.
      // IMPORTANT: write to DB *before* calling setCurrentSession so the
      // App.tsx effect reloads an already-populated session_documents row.
      let newSession: any = null
      try {
        const result = await window.api.invoke('sessions:create', { title: 'New Chat' })
        if (result.ok) {
          newSession = result.data
          sessionId = result.data.id
        }
      } catch (_) {}
      if (!sessionId || !newSession) return

      // Persist the toggle to DB first
      try {
        await window.api.invoke('documents:toggle-session', {
          documentId: docId,
          sessionId,
          active: true,
        })
      } catch (_) {}

      // Now switch to the new session — App.tsx effect will reload session
      // documents from DB (which already has our row) and call setSessionDocuments.
      addSession(newSession)
      setCurrentSession(sessionId)
      return
    }

    // Existing session — optimistic store update
    const current = sessionDocuments.find((sd) => sd.documentId === docId)
    try {
      await window.api.invoke('documents:toggle-session', {
        documentId: docId,
        sessionId,
        active: !current?.active,
      })
    } catch (_) {}
    toggleSessionDocument(docId)
  }

  // Collapse toggle button (always visible)
  const toggleBtn = (
    <button
      onClick={() => setDocPanelOpen(!isDocPanelOpen)}
      className="absolute -left-3 top-1/2 -translate-y-1/2 z-10 w-6 h-6 rounded-full bg-surface-elevated border border-border-default flex items-center justify-center text-text-muted hover:text-text-primary shadow-popover transition-colors"
      aria-label={isDocPanelOpen ? 'Collapse documents' : 'Expand documents'}
      title={isDocPanelOpen ? 'Collapse documents' : 'Expand documents (⌘D)'}
    >
      {isDocPanelOpen ? <ChevronRight size={12} /> : <ChevronLeft size={12} />}
    </button>
  )

  if (!isDocPanelOpen) {
    return <div className="relative w-0 shrink-0 border-l border-border-subtle">{toggleBtn}</div>
  }

  const sessionActive = new Set(
    sessionDocuments.filter((sd) => sd.active).map((sd) => sd.documentId)
  )
  const activeCount = sessionActive.size
  const activeMcpCount = sessionLinks.filter((l) => l.isActive).length

  return (
    <motion.div
      initial={{ width: 0, opacity: 0 }}
      animate={{ width: 280, opacity: 1 }}
      exit={{ width: 0, opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="relative flex flex-col w-[280px] shrink-0 border-l border-border-subtle bg-surface-base overflow-hidden"
    >
      {toggleBtn}

      {/* Tab strip */}
      <div className="flex items-center gap-1 h-10 px-2 border-b border-border-subtle shrink-0">
        <button
          onClick={() => setActiveTab('documents')}
          className={`flex items-center gap-1.5 h-7 px-2.5 rounded-md text-sm font-medium transition-colors ${
            activeTab === 'documents'
              ? 'bg-surface-active text-text-primary'
              : 'text-text-muted hover:text-text-primary hover:bg-surface-hover'
          }`}
        >
          <Layers size={12} />
          Docs
          {activeCount > 0 && (
            <span className="min-w-[18px] h-[18px] px-1 inline-flex items-center justify-center rounded-full text-2xs bg-accent/15 text-accent font-medium tabular-nums">
              {activeCount}
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveTab('mcp')}
          className={`flex items-center gap-1.5 h-7 px-2.5 rounded-md text-sm font-medium transition-colors ${
            activeTab === 'mcp'
              ? 'bg-surface-active text-text-primary'
              : 'text-text-muted hover:text-text-primary hover:bg-surface-hover'
          }`}
        >
          <Network size={12} />
          MCP
          {activeMcpCount > 0 && (
            <span className="min-w-[18px] h-[18px] px-1 inline-flex items-center justify-center rounded-full text-2xs bg-accent/15 text-accent font-medium tabular-nums">
              {activeMcpCount}
            </span>
          )}
        </button>
      </div>

      {/* Tab content */}
      {activeTab === 'mcp' ? (
        <McpPanel />
      ) : (
        <>
          {/* Header */}
          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <div className="flex items-center gap-2">
              <Layers size={14} className="text-text-muted" />
              <span className="text-sm font-medium text-text-primary">Documents</span>
              {activeCount > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 inline-flex items-center justify-center rounded-full text-2xs bg-accent/15 text-accent font-medium tabular-nums">
                  {activeCount} active
                </span>
              )}
            </div>
            <button
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-medium border border-border-default bg-surface-raised hover:bg-surface-hover text-text-primary transition-colors"
            >
              <Upload size={12} />
              Upload
            </button>
          </div>

          {/* Drop zone */}
          <div
            ref={dropRef}
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            className="mx-3 mb-3 px-4 py-4 rounded-lg border border-dashed border-border-default hover:border-border-muted hover:bg-surface-hover transition-colors cursor-pointer text-center"
            onClick={() => fileInputRef.current?.click()}
          >
            <FolderOpen size={18} className="text-text-muted mx-auto mb-1" />
            <p className="text-xs text-text-secondary">
              Drop files here or <span className="text-text-link">browse</span>
            </p>
            <p className="text-2xs text-text-muted mt-0.5">PDF, DOCX, TXT, CSV, JSON, code…</p>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPTED_EXTENSIONS}
            onChange={handleFileInput}
            className="hidden"
          />

          {/* Document list */}
          <div className="flex-1 overflow-y-auto px-3 pb-3 space-y-2 custom-scrollbar">
            {documents.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-24 gap-2 text-text-muted">
                <p className="text-sm">No documents yet</p>
              </div>
            ) : (
              documents.map((doc) => (
                <DocumentCard
                  key={doc.id}
                  doc={doc}
                  isActive={sessionActive.has(doc.id)}
                  onToggle={() => handleToggle(doc.id)}
                  onRemove={() => handleRemove(doc.id)}
                />
              ))
            )}
          </div>

          {/* Info footer */}
          {activeTab === 'documents' && activeCount > 0 && (
            <div className="px-4 py-2 border-t border-border-subtle">
              <p className="text-2xs text-text-muted">
                {activeCount} doc{activeCount !== 1 ? 's' : ''} will be included in your next
                message as context.
              </p>
            </div>
          )}
        </>
      )}
    </motion.div>
  )
}
