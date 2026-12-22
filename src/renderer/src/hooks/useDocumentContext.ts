import { useMemo } from 'react'
import { useDocumentStore } from '../store/documentStore'

const CHARS_PER_TOKEN = 4 // rough estimate

/**
 * Returns context character count and estimated token usage for documents
 * currently active in the session.
 */
export function useDocumentContext() {
  const { documents, sessionDocuments } = useDocumentStore()

  const activeDocIds = useMemo(
    () => new Set(sessionDocuments.filter((sd) => sd.active).map((sd) => sd.documentId)),
    [sessionDocuments]
  )

  const activeDocs = useMemo(
    () => documents.filter((d) => activeDocIds.has(d.id) && d.parseStatus === 'done'),
    [documents, activeDocIds]
  )

  const totalChars = useMemo(
    () => activeDocs.reduce((acc, d) => acc + (d.contentLength ?? 0), 0),
    [activeDocs]
  )

  const estimatedTokens = Math.ceil(totalChars / CHARS_PER_TOKEN)

  return {
    activeDocs,
    activeDocCount: activeDocs.length,
    totalChars,
    estimatedTokens,
    hasContext: activeDocs.length > 0,
  }
}
