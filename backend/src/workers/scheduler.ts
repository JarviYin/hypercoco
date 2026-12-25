import { runCopyEngine } from '../follows/copy-engine.js';
import { runLeadActivityEnrichment } from '../leads/activity-enricher.js';
import { refreshKolLivePositions } from '../leads/kol-positions.js';
import { alertAdmins } from '../lib/admin-alert.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { sanitizeUpstreamError } from '../lib/retry.js';
import { runAgentAuthExpiryReminder } from './agent-auth-expiry.js';
import { runCopyFillAudit } from './copy-fill-audit.js';
import { runEquitySnapshot } from './equity-snapshot.js';
import { runFillSync } from './fill-sync.js';
import { runLeadSync } from './lead-sync.js';
import { runRebateSync } from './rebate-sync.js';
import { runSpecialtyCandidateSync, runSpecialtyMetricsSync } from './specialty-sync.js';
import { runTradeExecutionReconciliation } from './trade-execution-reconcile.js';
import { runTransferMonitor } from './transfer-monitor.js';

/**
 * In-process scheduler for core Builder Code & copy-trading workers.
 * Starts are phase-shifted so boot never triggers a Hyperliquid API stampede.
 */

export type JobRunResult = { acted?: boolean } | undefined;

export interface ScheduledJob {
  name: string;
  intervalMs: number;
  initialDelayMs?: number;
  run: () => Promise<JobRunResult | unknown>;
}

const handles: NodeJS.Timeout[] = [];

export function startScheduler(jobs: ScheduledJob[]): void {
  for (const [index, job] of jobs.entries()) {
    const initialDelayMs = job.initialDelayMs ?? 10_000 + index * 2_000;
    logger.info(
      {
        name: job.name,
        intervalSeconds: Math.round(job.intervalMs / 1000),
        initialDelaySeconds: Math.round(initialDelayMs / 1000),
      },
      'scheduler: registering job',
    );
    const initial = setTimeout(() => {
      runJob(job);
      const recurring = setInterval(() => runJob(job), job.intervalMs);
      handles.push(recurring);
    }, initialDelayMs);
    handles.push(initial);
  }
}

export function stopScheduler(): void {
  for (const h of handles) {
    clearInterval(h);
    clearTimeout(h);
  }
  handles.length = 0;
}

const inflight = new Set<string>();

async function runJob(job: ScheduledJob): Promise<void> {
  if (inflight.has(job.name)) {
    logger.warn({ name: job.name }, 'scheduler: previous run still in flight, skipping tick');
    return;
  }
  inflight.add(job.name);
  const start = Date.now();
  try {
    await job.run();
    const durationMs = Date.now() - start;
    logger.info({ name: job.name, durationMs }, 'scheduler: job ok');
    if (durationMs > 2 * job.intervalMs) {
      await alertAdmins(`🐢 *Worker slow* \`${job.name}\` took ${Math.round(durationMs / 1000)}s`, {
        dedupeKey: `job-slow:${job.name}:${new Date().toISOString().slice(0, 13)}`,
      });
    }
  } catch (err) {
    const cleanErr = sanitizeUpstreamError(err, 240);
    logger.error(
      { name: job.name, err: cleanErr, durationMs: Date.now() - start },
      'scheduler: job failed',
    );
    const hourKey = new Date().toISOString().slice(0, 13);
    await alertAdmins(`⚠️ *Worker failed* \`${job.name}\`\n\`${cleanErr}\``, {
      dedupeKey: `job-fail:${job.name}:${hourKey}`,
    });
  } finally {
    inflight.delete(job.name);
  }
}

const ONE_MINUTE_MS = 60 * 1000;
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function defaultJobs(): ScheduledJob[] {
  return [
    {
      name: 'trade-execution-reconcile',
      intervalMs: ONE_MINUTE_MS,
      run: async () => {
        await runTradeExecutionReconciliation();
      },
    },
    {
      name: 'copy-fill-audit',
      intervalMs: ONE_MINUTE_MS,
      run: async () => {
        await runCopyFillAudit();
      },
    },
    {
      name: 'lead-sync',
      intervalMs: TWO_HOURS_MS,
      run: runLeadSync,
    },
    {
      name: 'kol-positions-warm',
      intervalMs: FIVE_MINUTES_MS,
      initialDelayMs: 15_000,
      run: () => refreshKolLivePositions(),
    },
    {
      name: 'lead-activity',
      intervalMs: FIVE_MINUTES_MS,
      initialDelayMs: 75_000,
      run: () => runLeadActivityEnrichment(),
    },
    {
      name: 'specialty-candidates',
      intervalMs: ONE_DAY_MS,
      run: runSpecialtyCandidateSync,
    },
    {
      name: 'specialty-metrics',
      intervalMs: FIFTEEN_MINUTES_MS,
      initialDelayMs: 135_000,
      run: runSpecialtyMetricsSync,
    },
    {
      name: 'transfer-monitor',
      intervalMs: FIVE_MINUTES_MS,
      run: runTransferMonitor,
    },
    {
      name: 'copy-engine',
      intervalMs: env.COPY_ENGINE_INTERVAL_SECONDS * 1000,
      run: runCopyEngine,
    },
    {
      name: 'rebate-sync',
      intervalMs: ONE_HOUR_MS,
      initialDelayMs: 180_000,
      run: async () => {
        await runRebateSync();
      },
    },
    {
      name: 'agent-auth-expiry',
      intervalMs: ONE_HOUR_MS,
      run: runAgentAuthExpiryReminder,
    },
    {
      name: 'fill-sync',
      intervalMs: FIFTEEN_MINUTES_MS,
      initialDelayMs: 210_000,
      run: async () => {
        await runFillSync();
      },
    },
    {
      name: 'equity-snapshot',
      intervalMs: SIX_HOURS_MS,
      initialDelayMs: 255_000,
      run: async () => {
        await runEquitySnapshot();
      },
    },
  ];
}
