import { prisma } from './db.js';
import { logger } from './logger.js';

export type EventType =
  | 'visitor'
  | 'ref_click'
  | 'connect'
  | 'auth_stage'
  | 'sign_in'
  | 'onboard_complete'
  | 'funded'
  | 'first_follow'
  | 'first_copy'
  | 'churn'
  | 'community_provenance_repair'
  | 'community_publish'
  | 'community_fork'
  | 'community_review'
  | 'competition_entry' // first time a user appears on a week's competition board
  | 'competition_settled' // a weekly competition was settled (properties: winners)
  | 'x_post' // we published (or auto-posted) an original tweet
  | 'quest_verify'; // Galxe/Zealy/affiliate hit POST /api/quest/verify-5k

export interface EventInput {
  type: EventType;
  anonymousId?: string | null;
  address?: string | null;
  userId?: string | null;
  refCode?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  properties?: Record<string, unknown> | null;
}

/**
 * Append a product-analytics event. Fire-and-forget: analytics must NEVER break
 * a user flow, so all errors are swallowed (logged, not thrown).
 */
export async function logEvent(e: EventInput): Promise<void> {
  try {
    await prisma.event.create({
      data: {
        type: e.type,
        anonymousId: e.anonymousId ?? null,
        address: e.address ? e.address.toLowerCase() : null,
        userId: e.userId ?? null,
        refCode: e.refCode ?? null,
        utmSource: e.utmSource ?? null,
        utmMedium: e.utmMedium ?? null,
        utmCampaign: e.utmCampaign ?? null,
        properties: (e.properties ?? undefined) as object | undefined,
      },
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message, type: e.type }, 'logEvent failed (ignored)');
  }
}

/**
 * Emit an event only the FIRST time it occurs for a user (idempotent). Used for
 * once-per-user milestones (onboard_complete / first_follow / first_copy): a
 * prior event of the same type for the same userId short-circuits. Fire-and-
 * forget — analytics must never break a flow.
 */
export async function logEventOnce(e: EventInput & { userId: string }): Promise<void> {
  try {
    const existing = await prisma.event.findFirst({
      where: { userId: e.userId, type: e.type },
      select: { id: true },
    });
    if (existing) return;
    await logEvent(e);
  } catch (err) {
    logger.warn({ err: (err as Error).message, type: e.type }, 'logEventOnce failed (ignored)');
  }
}
