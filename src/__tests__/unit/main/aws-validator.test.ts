/**
 * Unit tests for main/aws-validator.ts
 *
 * Tests the testAwsConnection function for all observable outcomes:
 * missing credentials, incomplete credentials, successful validation,
 * and SDK errors — all with the real AWS SDK and CredentialStore mocked.
 */

import { testAwsConnection } from '../../../main/aws-validator'

jest.mock('electron-log', () => ({ info: jest.fn(), error: jest.fn() }))
jest.mock('electron', () => require('../../__mocks__/electron'))

// ─── Mock the AWS SDK STS client ─────────────────────────────────────────────
const mockSend = jest.fn()
jest.mock('@aws-sdk/client-sts', () => ({
  STSClient: jest.fn().mockImplementation(() => ({ send: mockSend })),
  GetCallerIdentityCommand: jest.fn().mockImplementation(() => ({})),
}))

// ─── Mock CredentialStore ─────────────────────────────────────────────────────
jest.mock('../../../main/credential-store', () => ({
  CredentialStore: {
    getAwsCredentials: jest.fn(),
  },
}))

import { CredentialStore } from '../../../main/credential-store'
const mockGetCreds = CredentialStore.getAwsCredentials as jest.MockedFunction<
  typeof CredentialStore.getAwsCredentials
>

beforeEach(() => {
  jest.clearAllMocks()
})

describe('testAwsConnection', () => {
  it('returns failure when no credentials are configured', async () => {
    mockGetCreds.mockResolvedValue(null)

    const result = await testAwsConnection()

    expect(result.success).toBe(false)
    expect(result.error).toMatch(/no aws credentials/i)
  })

  it('returns failure when accessKeyId is missing', async () => {
    mockGetCreds.mockResolvedValue({
      accessKeyId: '',
      secretAccessKey: 'some-secret',
      region: 'us-east-1',
    })

    const result = await testAwsConnection()

    expect(result.success).toBe(false)
    expect(result.error).toMatch(/access key id or secret/i)
  })

  it('returns failure when secretAccessKey is missing', async () => {
    mockGetCreds.mockResolvedValue({
      accessKeyId: 'test-access-key-id',
      secretAccessKey: '',
      region: 'us-east-1',
    })

    const result = await testAwsConnection()

    expect(result.success).toBe(false)
    expect(result.error).toMatch(/access key id or secret/i)
  })

  it('returns success with account info when STS call succeeds', async () => {
    mockGetCreds.mockResolvedValue({
      accessKeyId: 'test-access-key-id',
      secretAccessKey: 'test-secret-access-key',
      region: 'eu-west-1',
    })
    mockSend.mockResolvedValue({
      Account: '123456789012',
      Arn: 'arn:aws:iam::123456789012:user/testuser',
      UserId: 'test-user-id',
    })

    const result = await testAwsConnection()

    expect(result.success).toBe(true)
    expect(result.account).toBe('123456789012')
    expect(result.arn).toMatch(/testuser/)
  })

  it('returns failure with the error message when STS call throws', async () => {
    mockGetCreds.mockResolvedValue({
      accessKeyId: 'test-access-key-id',
      secretAccessKey: 'test-secret-access-key',
      region: 'eu-west-1',
    })
    mockSend.mockRejectedValue(new Error('InvalidClientTokenId'))

    const result = await testAwsConnection()

    expect(result.success).toBe(false)
    expect(result.error).toContain('InvalidClientTokenId')
  })

  it('falls back to us-east-1 when no region is configured', async () => {
    const { STSClient } = require('@aws-sdk/client-sts')
    mockGetCreds.mockResolvedValue({
      accessKeyId: 'test-access-key-id',
      secretAccessKey: 'secret',
      region: '',
    })
    mockSend.mockResolvedValue({ Account: '111', Arn: 'arn:aws:iam::111:user/a', UserId: 'u' })

    await testAwsConnection()

    expect(STSClient).toHaveBeenCalledWith(expect.objectContaining({ region: 'us-east-1' }))
  })
})
