import assert from 'node:assert/strict'
import test from 'node:test'
import { adminGateCopy } from '../src/utils/adminGate.ts'

test('401 with a connected wallet asks the user to finish signing', () => {
  const copy = adminGateCopy({ status: 401, walletConnected: true })
  assert.equal(copy.kind, 'need-sign')
  assert.equal(copy.actionLabel, '完成签名')
  assert.match(copy.title, /打开看板/)
  assert.doesNotMatch(copy.title, /管理员账户/)
})

test('401 without a wallet asks the user to connect first', () => {
  const copy = adminGateCopy({ status: 401, walletConnected: false })
  assert.equal(copy.kind, 'need-connect')
  assert.equal(copy.actionLabel, null)
  assert.match(copy.title, /连接钱包/)
})

test('403 is a permission miss, not a missing signature', () => {
  const copy = adminGateCopy({ status: 403, walletConnected: true })
  assert.equal(copy.kind, 'forbidden')
  assert.equal(copy.actionLabel, null)
  assert.match(copy.title, /没有管理员权限/)
})

test('other errors keep the fallback and do not offer a sign button', () => {
  const copy = adminGateCopy({ status: 500, walletConnected: true, fallback: '服务挂了' })
  assert.equal(copy.kind, 'other')
  assert.equal(copy.title, '服务挂了')
  assert.equal(copy.actionLabel, null)
})

test('English locale returns English admin gate copy', () => {
  const needConnect = adminGateCopy({ status: 401, walletConnected: false, lang: 'en' })
  assert.equal(needConnect.kind, 'need-connect')
  assert.equal(/[\u4e00-\u9fff]/.test(needConnect.title), false)

  const needSign = adminGateCopy({ status: 401, walletConnected: true, lang: 'en' })
  assert.equal(needSign.kind, 'need-sign')
  assert.equal(needSign.actionLabel, 'Sign In')
  assert.equal(/[\u4e00-\u9fff]/.test(needSign.title), false)
})
