import { useEffect } from 'react'
import { useChatStore } from '../store/chatStore'
import { IPC } from '@shared/constants'
import type { IterationUpdate } from '@shared/types'

/**
 * useStream – subscribes to the rlm:iteration event and feeds it into chatStore.
 * Also subscribes to rlm:final / rlm:error to stop the streaming state.
 *
 * Mount once near the top of the component tree (App.tsx already does this via
 * direct event wiring; this hook is exported for isolated usage / tests).
 */
export function useStream() {
  const { addIteration, stopStreaming } = useChatStore()

  useEffect(() => {
    const unsubIteration = window.api.on(IPC.RLM_ITERATION, (update: IterationUpdate) => {
      // Route iteration to the correct session's streaming slot
      addIteration(update.sessionId, update)
    })

    const unsubFinal = window.api.on(
      IPC.RLM_FINAL,
      (data: { queryId: string; sessionId: string }) => {
        stopStreaming(data.sessionId, data.queryId)
      }
    )

    const unsubError = window.api.on(
      IPC.RLM_ERROR,
      (data: { queryId: string; sessionId: string }) => {
        stopStreaming(data.sessionId, data.queryId)
      }
    )

    return () => {
      unsubIteration()
      unsubFinal()
      unsubError()
    }
  }, [addIteration, stopStreaming])
}
