// Operator switch for the authorized copy execution worker. User-level consent,
// durable idempotency and reconciliation are enforced downstream; shadow keeps
// the scheduler off and never creates hypothetical user follows.
export function effectiveCopyEngineMode(configured: 'shadow' | 'live'): 'shadow' | 'live' {
  // COPY_ENGINE_MODE remains an operator-controlled, default-off switch. Per-
  // follow live authorization is enforced separately in the API and worker so
  // changing this setting can never upgrade legacy simulation follows.
  return configured;
}
