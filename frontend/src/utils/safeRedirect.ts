/** Keep auth return paths inside HyperCoco; never treat a query value as an external URL. */
export function safeAppRedirect(value: unknown, fallback = '/leaderboard?tab=follows'): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
    ? value
    : fallback
}
