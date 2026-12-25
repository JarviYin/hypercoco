import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';

export interface TraderNoteEntry {
  alias: string;
  note: string;
  updatedAt: string;
}

export type TraderNotesMap = Record<string, TraderNoteEntry>;

const NOTES_PREFIX = 'user:trader-notes:';
const MAX_NOTES_PER_USER = 200;
const memFallback = new Map<string, TraderNotesMap>();

const notesKey = (ownerAddr: string): string => `${NOTES_PREFIX}${ownerAddr.toLowerCase()}`;

function sanitizeMap(raw: unknown): TraderNotesMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: TraderNotesMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^0x[a-f0-9]{40}$/i.test(k) || !v || typeof v !== 'object') continue;
    const entry = v as Partial<TraderNoteEntry>;
    const alias = typeof entry.alias === 'string' ? entry.alias.trim().slice(0, 40) : '';
    const note = typeof entry.note === 'string' ? entry.note.trim().slice(0, 300) : '';
    if (!alias && !note) continue;
    out[k.toLowerCase()] = {
      alias,
      note,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString(),
    };
  }
  return out;
}

export async function readTraderNotes(ownerAddr: string): Promise<TraderNotesMap> {
  const key = notesKey(ownerAddr);
  try {
    const raw = await redis.get(key);
    if (!raw) return memFallback.get(key) ?? {};
    const parsed = sanitizeMap(JSON.parse(raw));
    memFallback.set(key, parsed);
    return parsed;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'trader-notes: redis read failed, using fallback');
    return memFallback.get(key) ?? {};
  }
}

async function writeTraderNotes(ownerAddr: string, map: TraderNotesMap): Promise<void> {
  const key = notesKey(ownerAddr);
  memFallback.set(key, map);
  try {
    await redis.set(key, JSON.stringify(map));
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'trader-notes: redis write failed');
  }
}

export async function upsertTraderNote(
  ownerAddr: string,
  targetAddr: string,
  input: { alias?: string; note?: string },
): Promise<TraderNotesMap> {
  const target = targetAddr.toLowerCase();
  const alias = (input.alias ?? '').trim().slice(0, 40);
  const note = (input.note ?? '').trim().slice(0, 300);
  const current = { ...(await readTraderNotes(ownerAddr)) };

  if (!alias && !note) {
    delete current[target];
  } else {
    if (!(target in current) && Object.keys(current).length >= MAX_NOTES_PER_USER) {
      const oldest = Object.entries(current).sort(
        (a, b) => Date.parse(a[1].updatedAt) - Date.parse(b[1].updatedAt),
      )[0]?.[0];
      if (oldest) delete current[oldest];
    }
    current[target] = {
      alias,
      note,
      updatedAt: new Date().toISOString(),
    };
  }

  await writeTraderNotes(ownerAddr, current);
  return current;
}

export async function deleteTraderNote(
  ownerAddr: string,
  targetAddr: string,
): Promise<TraderNotesMap> {
  const target = targetAddr.toLowerCase();
  const current = { ...(await readTraderNotes(ownerAddr)) };
  delete current[target];
  await writeTraderNotes(ownerAddr, current);
  return current;
}
