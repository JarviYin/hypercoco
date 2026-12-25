const EVM_ADDR_RE = /^0x[a-fA-F0-9]{40}$/

export function isValidEvmAddress(addr?: string | null): addr is `0x${string}` {
  return typeof addr === 'string' && EVM_ADDR_RE.test(addr.trim())
}

function extractStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null
  const e = err as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } }
  const s = e.status ?? e.statusCode ?? e.response?.status
  return typeof s === 'number' && Number.isFinite(s) ? s : null
}

function extractMessage(err: unknown): string {
  if (typeof err === 'string') return err
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message ?? '')
  }
  return ''
}

export function isRetryableHlError(err: unknown): boolean {
  const status = extractStatus(err)
  if (status !== null) {
    if (status === 400 || status === 422 || status === 401 || status === 403 || status === 404) {
      return false
    }
    if (status === 429 || status >= 500) {
      return true
    }
  }

  const msg = extractMessage(err)
  if (/\b(400|422)\b|unprocessable|bad request/i.test(msg)) {
    return false
  }

  if (
    /timeout|timed out|abort|network|failed to fetch|fetch failed|load failed|econnreset|etimedout|econnrefused|socket|429|500|502|503|504|rate limit|too many requests/i.test(
      msg,
    )
  ) {
    return true
  }

  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : ''
  if (/AbortError|TimeoutError|TypeError/i.test(name)) {
    return true
  }

  return false
}

export interface HlRetryOptions {
  maxRetries?: number
  baseDelayMs?: number
  maxDelayMs?: number
  shouldRetry?: (err: unknown) => boolean
}

export async function withHlRetry<T>(fn: () => Promise<T>, opts: HlRetryOptions = {}): Promise<T> {
  const maxRetries = opts.maxRetries ?? 2
  const baseDelayMs = opts.baseDelayMs ?? 300
  const maxDelayMs = opts.maxDelayMs ?? 3000
  const shouldRetry = opts.shouldRetry ?? isRetryableHlError

  let lastError: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn()
    } catch (err) {
      lastError = err
      if (attempt >= maxRetries || !shouldRetry(err)) {
        throw err
      }
      const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt))
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exp * 0.35)))
      await new Promise((resolve) => setTimeout(resolve, exp + jitter))
    }
  }
  throw lastError
}
