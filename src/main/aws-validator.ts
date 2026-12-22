/**
 * AWS credential validator using sts:GetCallerIdentity.
 * This is the ONLY AWS API call MIRA ever makes directly — and only when
 * the user explicitly clicks "Test Connection" in settings.
 */

import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts'
import log from 'electron-log'

import type { AwsTestResult } from '../shared/types'
import { CredentialStore } from './credential-store'

export async function testAwsConnection(): Promise<AwsTestResult> {
  try {
    const creds = await CredentialStore.getAwsCredentials()

    if (!creds) {
      return { success: false, error: 'No AWS credentials configured' }
    }

    if (!creds.accessKeyId || !creds.secretAccessKey) {
      return { success: false, error: 'Access Key ID or Secret Access Key is missing' }
    }

    const client = new STSClient({
      region: creds.region || 'us-east-1',
      credentials: {
        accessKeyId: creds.accessKeyId,
        secretAccessKey: creds.secretAccessKey,
        sessionToken: creds.sessionToken,
      },
    })

    const response = await client.send(new GetCallerIdentityCommand({}))

    log.info(`AWS connection test: Account=${response.Account} ARN=${response.Arn}`)

    return {
      success: true,
      account: response.Account,
      arn: response.Arn,
      userId: response.UserId,
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    log.error('AWS connection test failed:', message)
    return { success: false, error: message }
  }
}
