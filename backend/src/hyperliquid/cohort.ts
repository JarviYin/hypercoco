/**
 * HyperTracker 16-segment cohort classification.
 *
 * Segments do not return wallet lists directly — we hold a static copy of the
 * 16 definitions and classify each leaderboard entry locally based on perpEquity
 * and pnlAllTime. Pulled from docs.coinmarketman.com cohort-intelligence.md.
 */

export type CohortCategory = 'size' | 'pnl';

export interface CohortDefinition {
  id: number;
  slug: string; // machine-readable
  name: string; // display
  category: CohortCategory;
  emoji: string;
  matches: (wallet: { perpEquity: number; pnlAllTime: number }) => boolean;
}

// Size cohorts (mutually exclusive based on perpEquity)
const SIZE_COHORTS: CohortDefinition[] = [
  {
    id: 16,
    slug: 'shrimp',
    name: 'Shrimp',
    category: 'size',
    emoji: '🦐',
    matches: ({ perpEquity }) => perpEquity >= 0 && perpEquity < 250,
  },
  {
    id: 1,
    slug: 'fish',
    name: 'Fish',
    category: 'size',
    emoji: '🐟',
    matches: ({ perpEquity }) => perpEquity >= 250 && perpEquity < 10_000,
  },
  {
    id: 2,
    slug: 'dolphin',
    name: 'Dolphin',
    category: 'size',
    emoji: '🐬',
    matches: ({ perpEquity }) => perpEquity >= 10_000 && perpEquity < 50_000,
  },
  {
    id: 3,
    slug: 'apex_predator',
    name: 'Apex Predator',
    category: 'size',
    emoji: '🦈',
    matches: ({ perpEquity }) => perpEquity >= 50_000 && perpEquity < 100_000,
  },
  {
    id: 4,
    slug: 'small_whale',
    name: 'Small Whale',
    category: 'size',
    emoji: '🐋',
    matches: ({ perpEquity }) => perpEquity >= 100_000 && perpEquity < 500_000,
  },
  {
    id: 5,
    slug: 'whale',
    name: 'Whale',
    category: 'size',
    emoji: '🐳',
    matches: ({ perpEquity }) => perpEquity >= 500_000 && perpEquity < 1_000_000,
  },
  {
    id: 6,
    slug: 'tidal_whale',
    name: 'Tidal Whale',
    category: 'size',
    emoji: '🌊',
    matches: ({ perpEquity }) => perpEquity >= 1_000_000 && perpEquity < 5_000_000,
  },
  {
    id: 7,
    slug: 'leviathan',
    name: 'Leviathan',
    category: 'size',
    emoji: '🐉',
    matches: ({ perpEquity }) => perpEquity >= 5_000_000,
  },
];

// PnL cohorts (mutually exclusive based on pnlAllTime)
const PNL_COHORTS: CohortDefinition[] = [
  {
    id: 8,
    slug: 'money_printer',
    name: 'Money Printer',
    category: 'pnl',
    emoji: '💰',
    matches: ({ pnlAllTime }) => pnlAllTime >= 1_000_000,
  },
  {
    id: 9,
    slug: 'smart_money',
    name: 'Smart Money',
    category: 'pnl',
    emoji: '📈',
    matches: ({ pnlAllTime }) => pnlAllTime >= 100_000 && pnlAllTime < 1_000_000,
  },
  {
    id: 10,
    slug: 'grinder',
    name: 'Grinder',
    category: 'pnl',
    emoji: '📊',
    matches: ({ pnlAllTime }) => pnlAllTime >= 10_000 && pnlAllTime < 100_000,
  },
  {
    id: 11,
    slug: 'humble_earner',
    name: 'Humble Earner',
    category: 'pnl',
    emoji: '🙏',
    matches: ({ pnlAllTime }) => pnlAllTime > 0 && pnlAllTime < 10_000,
  },
  {
    id: 12,
    slug: 'exit_liquidity',
    name: 'Exit Liquidity',
    category: 'pnl',
    emoji: '🤡',
    matches: ({ pnlAllTime }) => pnlAllTime <= 0 && pnlAllTime > -10_000,
  },
  {
    id: 13,
    slug: 'semi_rekt',
    name: 'Semi-Rekt',
    category: 'pnl',
    emoji: '🔥',
    matches: ({ pnlAllTime }) => pnlAllTime <= -10_000 && pnlAllTime > -100_000,
  },
  {
    id: 14,
    slug: 'full_rekt',
    name: 'Full Rekt',
    category: 'pnl',
    emoji: '🚨',
    matches: ({ pnlAllTime }) => pnlAllTime <= -100_000 && pnlAllTime > -1_000_000,
  },
  {
    id: 15,
    slug: 'giga_rekt',
    name: 'Giga Rekt',
    category: 'pnl',
    emoji: '💀',
    matches: ({ pnlAllTime }) => pnlAllTime <= -1_000_000,
  },
];

export const ALL_COHORTS: readonly CohortDefinition[] = [...SIZE_COHORTS, ...PNL_COHORTS];

/**
 * Classify a wallet into one size cohort and one PnL cohort.
 * For `SmartMoney.cohort` storage we use the PnL cohort (more relevant for
 * "smart money" selection); size cohort is returned for UI badges.
 */
export function classify(wallet: { perpEquity: number; pnlAllTime: number }): {
  pnlCohort: CohortDefinition;
  sizeCohort: CohortDefinition;
} {
  const pnl = PNL_COHORTS.find((c) => c.matches(wallet));
  const size = SIZE_COHORTS.find((c) => c.matches(wallet));
  if (!pnl || !size) {
    throw new Error(
      `Cohort classification gap for wallet (perpEquity=${wallet.perpEquity}, pnlAllTime=${wallet.pnlAllTime})`,
    );
  }
  return { pnlCohort: pnl, sizeCohort: size };
}
