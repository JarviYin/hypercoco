import { prisma } from '../lib/db.js';
import { logEventOnce } from '../lib/events.js';

/**
 * Mark that the user has signed approveBuilderFee for the HyperCoco builder
 * with the given max fee rate (basis points). MVP trusts the frontend that
 * the on-chain broadcast succeeded; a V1.5 worker can independently confirm
 * via HL info endpoint.
 */
export async function markBuilderApproved(userAddress: string, maxFeeBps: number): Promise<void> {
  const addr = userAddress.toLowerCase();
  const user = await prisma.user.update({
    where: { address: addr },
    data: {
      builderApproved: true,
      builderMaxFeeBps: maxFeeBps,
      builderApprovedAt: new Date(),
    },
    select: { id: true },
  });
  // Builder-fee approval is the last mandatory onboarding gate → onboarding
  // complete. Idempotent: fires once per user.
  void logEventOnce({ type: 'onboard_complete', userId: user.id, address: addr });
}
