import { create } from 'zustand'
import type { Document, DocumentParseStatus } from '@shared/types'

/** Lightweight session↔document linking stored in the renderer */
export interface SessionDocLink {
  documentId: string
  active: boolean
}

interface DocumentState {
  documents: Document[]
  /** Links for the currently active session */
  sessionDocuments: SessionDocLink[]
  isDocPanelOpen: boolean

  setDocuments: (docs: Document[]) => void
  addDocument: (doc: Document, active?: boolean) => void
  updateDocument: (docId: string, updates: Partial<Document>) => void
  updateDocumentStatus: (
    docId: string,
    status: DocumentParseStatus,
    error?: string,
    chunkCount?: number,
    metadata?: Record<string, unknown>
  ) => void
  removeDocument: (docId: string) => void
  setSessionDocuments: (links: SessionDocLink[]) => void
  toggleSessionDocument: (docId: string) => void
  setDocPanelOpen: (open: boolean) => void
}

export const useDocumentStore = create<DocumentState>((set) => ({
  documents: [],
  sessionDocuments: [],
  isDocPanelOpen: true,

  setDocuments: (documents) => set({ documents }),

  addDocument: (doc, active = false) =>
    set((state) => ({
      documents: [doc, ...state.documents],
      sessionDocuments: [...state.sessionDocuments, { documentId: doc.id, active }],
    })),

  updateDocument: (docId, updates) =>
    set((state) => ({
      documents: state.documents.map((d) => (d.id === docId ? { ...d, ...updates } : d)),
    })),

  updateDocumentStatus: (docId, status, error, chunkCount, metadata) =>
    set((state) => ({
      documents: state.documents.map((d) =>
        d.id === docId
          ? {
              ...d,
              parseStatus: status,
              parseError: error,
              chunkCount: chunkCount ?? d.chunkCount,
              metadata: metadata ?? d.metadata,
            }
          : d
      ),
    })),

  removeDocument: (docId) =>
    set((state) => ({
      documents: state.documents.filter((d) => d.id !== docId),
      sessionDocuments: state.sessionDocuments.filter((sd) => sd.documentId !== docId),
    })),

  setSessionDocuments: (sessionDocuments) => set({ sessionDocuments }),

  toggleSessionDocument: (docId) =>
    set((state) => {
      const existing = state.sessionDocuments.find((sd) => sd.documentId === docId)
      if (!existing) {
        // Doc not yet linked to this session — add it as active
        return {
          sessionDocuments: [...state.sessionDocuments, { documentId: docId, active: true }],
        }
      }
      return {
        sessionDocuments: state.sessionDocuments.map((sd) =>
          sd.documentId === docId ? { ...sd, active: !sd.active } : sd
        ),
      }
    }),

  setDocPanelOpen: (open) => set({ isDocPanelOpen: open }),
}))
