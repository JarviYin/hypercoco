import assert from 'node:assert/strict'
import test from 'node:test'
import { isRetryableHlError, isValidEvmAddress, withHlRetry } from '../src/utils/hlRetry.ts'

test('isValidEvmAddress validates 0x + 40 hex chars', () => {
  assert.equal(isValidEvmAddress('0x321f7193eadbacb67eff00f76b975a487e5b1c84'), true)
  assert.equal(isValidEvmAddress('0x321F7193EADBACB67EFF00F76B975A487E5B1C84'), true)
  assert.equal(isValidEvmAddress(''), false)
  assert.equal(isValidEvmAddress(null), false)
  assert.equal(isValidEvmAddress(undefined), false)
  assert.equal(isValidEvmAddress('0x1234'), false)
  assert.equal(isValidEvmAddress('321f7193eadbacb67eff00f76b975a487e5b1c84'), false)
})

test('withHlRetry retries transient network/timeout/429/5xx errors up to maxRetries', async () => {
  let calls = 0
  const res = await withHlRetry(
    async () => {
      calls += 1
      if (calls < 3) {
        const err = new Error('Request timeout')
        throw err
      }
      return 'ok'
    },
    { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
  )
  assert.equal(res, 'ok')
  assert.equal(calls, 3)
})

test('withHlRetry retries 429 and 503 status errors', async () => {
  let calls = 0
  const res = await withHlRetry(
    async () => {
      calls += 1
      if (calls === 1) throw Object.assign(new Error('Too many requests'), { status: 429 })
      if (calls === 2) throw Object.assign(new Error('Service unavailable'), { status: 503 })
      return 42
    },
    { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
  )
  assert.equal(res, 42)
  assert.equal(calls, 3)
})

test('withHlRetry never retries 400 or 422 client validation errors', async () => {
  let calls422 = 0
  await assert.rejects(
    () =>
      withHlRetry(
        async () => {
          calls422 += 1
          throw Object.assign(new Error('Unprocessable Entity'), { status: 422 })
        },
        { maxRetries: 2, baseDelayMs: 1 },
      ),
    /Unprocessable/,
  )
  assert.equal(calls422, 1)

  let calls400 = 0
  await assert.rejects(
    () =>
      withHlRetry(
        async () => {
          calls400 += 1
          throw Object.assign(new Error('400 Bad Request'), { status: 400 })
        },
        { maxRetries: 2, baseDelayMs: 1 },
      ),
    /400/,
  )
  assert.equal(calls400, 1)
  assert.equal(isRetryableHlError(new Error('HTTP 422 Unprocessable')), false)
})
