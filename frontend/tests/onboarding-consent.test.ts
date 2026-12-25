import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'

// Execute the actual SFC handlers with inert wallet/API dependencies. No DOM,
// identity, network connection, or signing key is needed for these consent tests.
function handler(file: string, name: string, dependencies: Record<string, unknown>) {
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
  const source = ts.createSourceFile(file, descriptor.scriptSetup!.content, ts.ScriptTarget.Latest, true)
  let expression = ''
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
      expression = statement.getText(source)
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.name.getText(source) === name && declaration.initializer) {
          expression = declaration.initializer.getText(source)
        }
      }
    }
    if (name === 'mounted' && ts.isExpressionStatement(statement) &&
        ts.isCallExpression(statement.expression) && statement.expression.expression.getText(source) === 'onMounted') {
      expression = statement.expression.arguments[0]!.getText(source)
    }
  }
  assert.ok(expression, `handler ${name} exists in ${file}`)
  const javascript = ts.transpileModule(`module.exports = (${expression})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const module = { exports: undefined as unknown }
  vm.runInNewContext(javascript, { ...dependencies, module }, { timeout: 1_000 })
  return module.exports as (...args: unknown[]) => Promise<void>
}

function onboarding(options: { authenticated?: boolean; agent?: boolean; builder?: boolean; reject?: 'agent' | 'fee'; auto?: boolean; walletActionsEnabled?: boolean; builderFeeBps?: number } = {}) {
  const calls: string[] = []
  const state = { agent: options.agent ?? false, builder: options.builder ?? false, reject: options.reject }
  const dependencies = {
    isAuthenticated: { value: options.authenticated ?? true },
    hasAgent: { get value() { return state.agent } },
    hasBuilder: { get value() { return state.builder } },
    walletActionsEnabled: { value: options.walletActionsEnabled ?? true },
    builderFeeBps: { value: options.builderFeeBps ?? 4 },
    readyToTrade: { value: true },
    isZh: { value: true },
    returnPath: { value: '/trade' },
    route: { query: options.auto ? { auto: '1', redirect: '/trade' } : {} },
    router: { replace: () => { calls.push('login') } },
    refreshMe: async () => { calls.push('refresh') },
    loadReadiness: async () => { calls.push('readiness') },
    handleActivateAgent: async () => { calls.push('automatic-signature') },
    activateAgentWallet: async () => {
      calls.push('agent')
      if (state.reject === 'agent') throw Object.assign(new Error('User rejected'), { code: 4001 })
      state.agent = true
    },
    approveBuilderFee: async (bps: number) => {
      assert.equal(bps, options.builderFeeBps ?? 4)
      calls.push('fee')
      if (state.reject === 'fee') throw Object.assign(new Error('User rejected'), { code: 4001 })
      state.builder = true
    },
    t: (key: string) => key,
    ElMessage: {
      success: (key: string) => { calls.push(key) },
      warning: (key: string) => { calls.push(key) },
      info: () => {},
      error: (message: string) => { calls.push(`error:${message}`) },
    },
    WalletAccountMismatchError: class extends Error {},
    WalletAuthorizationError: class extends Error {},
  }
  return {
    calls, state,
    mount: handler('../src/views/Onboard.vue', 'mounted', dependencies),
    activate: handler('../src/views/Onboard.vue', 'handleActivateAgent', dependencies),
  }
}

test('an authenticated visit, including a legacy auto link, never starts a trading signature', async () => {
  for (const auto of [false, true]) {
    const page = onboarding({ auto })
    await page.mount()
    assert.deepEqual(page.calls, ['refresh', 'readiness'])
  }
})

test('an unauthenticated visit returns to login without asking for trading authorization', async () => {
  const page = onboarding({ authenticated: false, auto: true })
  await page.mount()
  assert.deepEqual(page.calls, ['login'])
})

test('wallet login routes to the authorization page without requesting automatic consent', async () => {
  let destination: { path: string; query?: Record<string, unknown> } | undefined
  const calls: string[] = []
  const connect = handler('../src/components/WalletConnect.vue', 'connectAndSignIn', {
    connectWallet: async () => true,
    trackEvent: () => {},
    isAuthenticated: { value: false },
    signIn: async () => { calls.push('login-signature') },
    me: { value: { agentApprovedAt: null, builderApproved: false } },
    router: { push: (value: typeof destination) => { destination = value } },
    ElMessage: { warning: () => { assert.fail('unexpected login warning') } },
  })
  await connect()
  assert.deepEqual(calls, ['login-signature'])
  assert.equal(destination?.path, '/onboard')
  assert.equal(destination?.query?.auto, undefined)
})

test('an explicit action requests the agent first and the unchanged fee cap second', async () => {
  const page = onboarding()
  await page.activate()
  assert.deepEqual(page.calls.filter(value => value === 'agent' || value === 'fee'), ['agent', 'fee'])
  assert.equal(page.state.agent && page.state.builder, true)
})

test('a simulated or non-mainnet readiness state never starts a wallet authorization', async () => {
  const page = onboarding({ walletActionsEnabled: false })
  await page.activate()
  assert.equal(page.calls.includes('agent'), false)
  assert.equal(page.calls.includes('fee'), false)
  assert.ok(page.calls.some(value => value.startsWith('error:')))
})

test('a custom operator cap is passed to approval independently of discounts', async () => {
  const page = onboarding({ builderFeeBps: 7 })
  await page.activate()
  assert.deepEqual(page.calls.filter(value => value === 'agent' || value === 'fee'), ['agent', 'fee'])
})

test('rejecting the first signature leaves both permissions incomplete and allows retry', async () => {
  const page = onboarding({ reject: 'agent' })
  await page.activate()
  assert.equal(page.state.agent || page.state.builder, false)
  assert.equal(page.calls.includes('fee'), false)
  assert.equal(page.calls.includes('onboardSignCancelled'), true)
  page.state.reject = undefined
  await page.activate()
  assert.equal(page.state.agent && page.state.builder, true)
})

test('rejecting the fee signature preserves the agent and retries only the missing approval', async () => {
  const page = onboarding({ reject: 'fee' })
  await page.activate()
  assert.equal(page.state.agent, true)
  assert.equal(page.state.builder, false)
  page.state.reject = undefined
  await page.activate()
  assert.deepEqual(page.calls.filter(value => value === 'agent' || value === 'fee'), ['agent', 'fee', 'fee'])
  assert.equal(page.state.builder, true)
})

test('completed permissions do not request any signature again', async () => {
  const page = onboarding({ agent: true, builder: true })
  await page.activate()
  assert.equal(page.calls.includes('agent') || page.calls.includes('fee'), false)
})

test('English and Chinese explain two signatures and the fee authorization cap before consent', () => {
  for (const locale of ['en', 'zh']) {
    const copy = JSON.parse(readFileSync(new URL(`../src/i18n/locales/${locale}.json`, import.meta.url), 'utf8'))
    for (const key of ['onboardStepTradingDesc', 'onboardTradingBody']) {
      assert.match(copy[key], /2/, `${locale}.${key} discloses the signature count`)
      assert.match(copy[key], /\{feeCap\}/, `${locale}.${key} discloses the fee cap`)
    }
    assert.match(copy.onboardBuilderOnlyBody, /cap|上限/)
  }
})
