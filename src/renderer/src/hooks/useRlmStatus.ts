import { useEffect } from 'react'
import { useRLMStore } from '../store/rlmStore'
import { IPC } from '@shared/constants'
import type { RLMStatusInfo } from '@shared/types'

/**
 * useRlmStatus – subscribes to rlm:status-change events and syncs
 * the RLM store's statusInfo. Mount once in App.tsx or wherever appropriate.
 */
export function useRlmStatus() {
  const { statusInfo, setStatusInfo } = useRLMStore()

  useEffect(() => {
    const unsub = window.api.on(IPC.RLM_STATUS_CHANGE, (info: RLMStatusInfo) => {
      setStatusInfo(info)
    })
    return unsub
  }, [setStatusInfo])

  return statusInfo
}
