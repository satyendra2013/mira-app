/**
 * Electron-log configuration with secret sanitization.
 * Must be called before any log.* calls.
 */

import log from 'electron-log'

// Secret patterns to redact from all log output
const SECRET_PATTERNS = [
  // AWS credential env-var assignments
  /AWS_SECRET_ACCESS_KEY[=:\s]+[\w+/=]+/gi,
  /AWS_SESSION_TOKEN[=:\s]+[\w+/=]+/gi,
  // AWS Access Key IDs (AKIA / ASIA / AROA prefix, 20 chars)
  /\b(AKIA|ASIA|AROA|AIDA|ANPA|ANVA|APKA)[A-Z0-9]{16}\b/g,
  // JSON credential fields
  /"(aws_access_key_id|aws_secret_access_key|aws_session_token)"\s*:\s*"[^"]*"/gi,
  /"secretAccessKey"\s*:\s*"[^"]+"/gi,
  /"sessionToken"\s*:\s*"[^"]+"/gi,
  /"value"\s*:\s*"[^"]{16,}"/gi, // token values
  /[A-Za-z0-9+/]{40,}={0,2}/g, // long base64 strings (potential secrets)
]

function sanitize(value: string): string {
  let result = value
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, (match) => {
      const key = match.split(/[=:\s"]+/)[0]
      return `${key}=[REDACTED]`
    })
  }
  return result
}

export function setupLogger(): void {
  // Configure file transport
  log.transports.file.level = 'info'
  log.transports.file.maxSize = 10 * 1024 * 1024 // 10 MB
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}'

  // Configure console transport (dev only)
  log.transports.console.level = process.env.NODE_ENV === 'development' ? 'debug' : 'warn'
  log.transports.console.format = '[{h}:{i}:{s}] [{level}] {text}'

  // Secret sanitization hook — runs on ALL transports
  log.hooks.push((message) => {
    message.data = message.data.map((item: unknown) => {
      if (typeof item === 'string') return sanitize(item)
      if (typeof item === 'object' && item !== null) {
        try {
          return JSON.parse(sanitize(JSON.stringify(item)))
        } catch {
          return item
        }
      }
      return item
    })
    return message
  })

  log.info('Logger initialized')
}

export function getLogFilePath(): string {
  return log.transports.file.getFile().path
}

export { log }
