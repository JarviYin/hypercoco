import { getCanonicalSymbol } from '../markets/catalog.js';
import { LIVE_COPY_AUTHORIZATION_VERSION_V2 } from './live-authorization.js';

export interface FollowScopeRecord {
  liveAuthorizationVersion: number | null;
  scopeType: string | null;
  scopeKey: string | null;
  scopeSymbols: unknown;
  scopeCatalogVersion: string | null;
}

export function frozenScopeSymbols(scopeSymbols: unknown): string[] | null {
  if (!Array.isArray(scopeSymbols) || scopeSymbols.length === 0) return null;
  const symbols = scopeSymbols.filter((value): value is string => typeof value === 'string');
  return symbols.length === scopeSymbols.length ? symbols : null;
}

/** V1 remains whole-account. V2 fails closed unless the persisted scope is
 * complete and the incoming market is one of the symbols frozen at consent. */
export function isRiskIncreaseWithinScope(
  follow: FollowScopeRecord,
  coin: string,
): { allowed: boolean; reason?: string } {
  if (follow.liveAuthorizationVersion !== LIVE_COPY_AUTHORIZATION_VERSION_V2) {
    return { allowed: true };
  }
  if (follow.scopeType !== 'theme' || !follow.scopeKey || !follow.scopeCatalogVersion) {
    return { allowed: false, reason: 'invalid V2 theme authorization scope' };
  }
  const symbols = frozenScopeSymbols(follow.scopeSymbols);
  if (!symbols) return { allowed: false, reason: 'invalid V2 frozen symbol list' };
  const canonical = getCanonicalSymbol(coin);
  if (!canonical || !symbols.includes(canonical)) {
    return {
      allowed: false,
      reason: `outside authorized theme: ${follow.scopeKey}`,
    };
  }
  return { allowed: true };
}
