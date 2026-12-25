import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { encryptAgentKey } from '../lib/crypto.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { loadAndUpgradeAgentKey } from '../live-agent/agent-key.js';

export interface AgentWalletRecord {
  agentAddress: string;
  /** ms epoch */
  generatedAt: number;
}

/**
 * Ensure the user has an Agent Wallet. If one already exists return it
 * unchanged; otherwise generate a new private key, encrypt it, store it.
 * The plain private key NEVER leaves this function — callers only get the
 * agentAddress for the user to sign approveAgent against.
 */
export async function ensureAgentWallet(userAddress: string): Promise<AgentWalletRecord> {
  const addr = userAddress.toLowerCase();
  const user = await prisma.user.findUnique({
    where: { address: addr },
    select: { agentAddress: true, updatedAt: true },
  });
  if (user?.agentAddress) {
    return { agentAddress: user.agentAddress, generatedAt: user.updatedAt.getTime() };
  }

  const privateKey = generatePrivateKey();
  const agentAddress = privateKeyToAccount(privateKey).address.toLowerCase();
  const encryptedKey = encryptAgentKey(privateKey);

  // Ensure a row exists (SIWE login already creates it; bare-create defensively).
  await prisma.user.upsert({ where: { address: addr }, create: { address: addr }, update: {} });
  // ATOMIC CLAIM: set the agent ONLY if still unset. Two concurrent onboarding calls
  // (double-click / React double-invoke / retry) would otherwise each generate a
  // DIFFERENT key and the last upsert would clobber the first — leaving the stored key
  // mismatched with the agent the user approved on HL = a permanent, silent trade
  // failure. Exactly one caller's updateMany matches (count 1); the rest read the winner.
  const claimed = await prisma.user.updateMany({
    where: { address: addr, agentAddress: null },
    data: { agentAddress, agentKmsKeyId: encryptedKey },
  });
  if (claimed.count === 1) {
    logger.info({ userAddress: addr, agentAddress }, 'agent wallet generated');
    return { agentAddress, generatedAt: Date.now() };
  }
  // Lost the race → return whichever agent won (never our clobbered-away one).
  const winner = await prisma.user.findUnique({
    where: { address: addr },
    select: { agentAddress: true, updatedAt: true },
  });
  if (!winner?.agentAddress) throw new Error(`ensureAgentWallet: no agent after claim for ${addr}`);
  return { agentAddress: winner.agentAddress, generatedAt: winner.updatedAt.getTime() };
}

/** Read the agent address currently stored for a user (no generation). Used by the
 *  confirm route to verify the client-signed action approves OUR agent, not a stale
 *  or tampered one. */
export async function getStoredAgentAddress(userAddress: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { address: userAddress.toLowerCase() },
    select: { agentAddress: true },
  });
  return user?.agentAddress ?? null;
}

/**
 * INTERNAL — fetch and decrypt the agent private key. Used by future signing
 * paths (hl-trading executor V2, copy-trading worker). Returns undefined if
 * the user has no agent wallet yet.
 */
export async function loadAgentPrivateKey(userAddress: string): Promise<string | undefined> {
  const user = await prisma.user.findUnique({
    where: { address: userAddress.toLowerCase() },
    select: { id: true, agentKmsKeyId: true },
  });
  if (!user?.agentKmsKeyId) return undefined;
  return loadAndUpgradeAgentKey({ userId: user.id, encryptedKey: user.agentKmsKeyId });
}

/**
 * Record that the user has signed approveAgent and the agent is now live.
 */
export async function markAgentApproved(userAddress: string): Promise<void> {
  await prisma.user.update({
    where: { address: userAddress.toLowerCase() },
    data: { agentApprovedAt: new Date() },
  });
}
