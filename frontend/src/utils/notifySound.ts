import { ref } from 'vue'

export type NotifySoundKind = 'incoming' | 'approved' | 'rejected' | 'submitted'

const MUTE_KEY = 'hc_notify_sound_muted'

function readInitialMuted(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(MUTE_KEY) === '1'
  } catch {
    return false
  }
}

export const soundMuted = ref<boolean>(readInitialMuted())

export function isSoundMuted(): boolean {
  return soundMuted.value
}

export function setSoundMuted(muted: boolean): void {
  soundMuted.value = muted
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0')
    }
  } catch {
    // ignore storage errors
  }
}

export function toggleSoundMuted(): boolean {
  const next = !soundMuted.value
  setSoundMuted(next)
  if (!next) {
    playNotifySound('submitted')
  }
  return next
}

let sharedCtx: AudioContext | null = null
let unlockInstalled = false

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  try {
    if (!sharedCtx) sharedCtx = new Ctor()
    if (sharedCtx.state === 'suspended') {
      void sharedCtx.resume().catch(() => {})
    }
    return sharedCtx
  } catch {
    return null
  }
}

/**
 * Unlock Web Audio on the first user gesture so background polling alerts
 * (new pending application or review completion) play reliably.
 */
export function installSoundUnlockListener(): void {
  if (unlockInstalled || typeof window === 'undefined') return
  unlockInstalled = true
  const unlock = () => {
    const ctx = getAudioContext()
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    if (ctx && ctx.state === 'running') {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }
  window.addEventListener('pointerdown', unlock, { passive: true })
  window.addEventListener('keydown', unlock, { passive: true })
}

interface ToneStep {
  freq: number
  start: number
  dur: number
  type: OscillatorType
  gain: number
}

const SOUND_PATTERNS: Record<NotifySoundKind, ToneStep[]> = {
  // Crisp ascending double-chime for incoming review tasks
  incoming: [
    { freq: 587.33, start: 0, dur: 0.14, type: 'triangle', gain: 0.16 }, // D5
    { freq: 880.0, start: 0.12, dur: 0.24, type: 'sine', gain: 0.18 }, // A5
    { freq: 1174.66, start: 0.24, dur: 0.28, type: 'sine', gain: 0.12 }, // D6
  ],
  // Bright major arpeggio for approvals & rebate boosts
  approved: [
    { freq: 523.25, start: 0, dur: 0.12, type: 'triangle', gain: 0.15 }, // C5
    { freq: 659.25, start: 0.09, dur: 0.13, type: 'triangle', gain: 0.16 }, // E5
    { freq: 783.99, start: 0.18, dur: 0.16, type: 'sine', gain: 0.17 }, // G5
    { freq: 1046.5, start: 0.28, dur: 0.3, type: 'sine', gain: 0.15 }, // C6
  ],
  // Soft two-tone descending alert for rejections
  rejected: [
    { freq: 392.0, start: 0, dur: 0.16, type: 'triangle', gain: 0.14 }, // G4
    { freq: 311.13, start: 0.15, dur: 0.26, type: 'sine', gain: 0.14 }, // Eb4
  ],
  // Short clean confirmation ping for submissions
  submitted: [
    { freq: 659.25, start: 0, dur: 0.1, type: 'sine', gain: 0.13 }, // E5
    { freq: 880.0, start: 0.08, dur: 0.18, type: 'sine', gain: 0.14 }, // A5
  ],
}

/**
 * Play a synthesized Web Audio notification tone. Never throws; safely no-ops
 * when muted or when Web Audio is unavailable.
 */
export function playNotifySound(kind: NotifySoundKind): boolean {
  if (soundMuted.value) return false
  const ctx = getAudioContext()
  if (!ctx) return false
  try {
    const now = ctx.currentTime + 0.01
    for (const step of SOUND_PATTERNS[kind]) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = step.type
      osc.frequency.setValueAtTime(step.freq, now + step.start)

      gain.gain.setValueAtTime(0.0001, now + step.start)
      gain.gain.exponentialRampToValueAtTime(step.gain, now + step.start + 0.018)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + step.start + step.dur)

      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + step.start)
      osc.stop(now + step.start + step.dur + 0.02)
    }
    return true
  } catch {
    return false
  }
}
