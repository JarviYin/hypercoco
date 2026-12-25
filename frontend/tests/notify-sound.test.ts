import test from 'node:test'
import assert from 'node:assert/strict'
import { isSoundMuted, playNotifySound, setSoundMuted, toggleSoundMuted } from '../src/utils/notifySound.ts'

test('notifySound persists mute state and toggles cleanly', () => {
  setSoundMuted(false)
  assert.equal(isSoundMuted(), false)
  assert.equal(toggleSoundMuted(), true)
  assert.equal(isSoundMuted(), true)
  assert.equal(toggleSoundMuted(), false)
  assert.equal(isSoundMuted(), false)
})

test('notifySound safely no-ops when muted or without AudioContext in Node env', () => {
  setSoundMuted(true)
  assert.equal(playNotifySound('incoming'), false)
  setSoundMuted(false)
  assert.equal(playNotifySound('approved'), false)
})
