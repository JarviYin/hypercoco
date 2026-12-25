/**
 * Parse human-written environment flags explicitly. JavaScript's Boolean('false')
 * is true, which makes z.coerce.boolean() unsafe for deployment kill-switches.
 */
export function parseEnvBoolean(value: unknown, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return fallback;
}
