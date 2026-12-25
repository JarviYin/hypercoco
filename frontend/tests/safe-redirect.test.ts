import assert from 'node:assert/strict'
import test from 'node:test'
import { safeAppRedirect } from '../src/utils/safeRedirect.ts'

test('only returns local application redirect paths', () => {
  assert.equal(safeAppRedirect('/leaderboard?tab=follows'), '/leaderboard?tab=follows')
  assert.equal(safeAppRedirect('//phishing.example'), '/leaderboard?tab=follows')
  assert.equal(safeAppRedirect('https://phishing.example'), '/leaderboard?tab=follows')
  assert.equal(safeAppRedirect(undefined), '/leaderboard?tab=follows')
})
