/**
 * Credential store — holds STATUS FLAGS only, never actual secret values.
 * All secret read/write operations go through the main process via IPC.
 */
import { create } from 'zustand'
import type { ApiToken } from '@shared/types'

export type AwsTestResult = {
  success: boolean
  account?: string
  arn?: string
  userId?: string
  error?: string
}

interface CredentialState {
  /** Simple flag: 'configured' | 'not-configured' | 'unknown' */
  awsStatus: 'configured' | 'not-configured' | 'unknown'
  tokens: ApiToken[]
  isTestingAws: boolean
  awsTestResult: AwsTestResult | null

  setAwsStatus: (status: CredentialState['awsStatus']) => void
  setTokens: (tokens: ApiToken[]) => void
  setTestingAws: (v: boolean) => void
  setTestResult: (result: AwsTestResult | null) => void
  addToken: (token: ApiToken) => void
  removeToken: (id: string) => void
}

export const useCredentialStore = create<CredentialState>((set) => ({
  awsStatus: 'unknown',
  tokens: [],
  isTestingAws: false,
  awsTestResult: null,

  setAwsStatus: (awsStatus) => set({ awsStatus }),
  setTokens: (tokens) => set({ tokens }),
  setTestingAws: (isTestingAws) => set({ isTestingAws }),
  setTestResult: (awsTestResult) => set({ awsTestResult }),
  addToken: (token) =>
    set((state) => ({
      tokens: state.tokens.some((t) => t.id === token.id)
        ? state.tokens.map((t) => (t.id === token.id ? token : t))
        : [...state.tokens, token],
    })),
  removeToken: (id) => set((state) => ({ tokens: state.tokens.filter((t) => t.id !== id) })),
}))
