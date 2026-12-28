import { prisma } from '../lib/db.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';
import { getOrCreateReferralCode } from '../lib/referral-code.js';
import { RWA_SECTORS, type RwaSector } from './hip3-rwa.js';

export type PartnerApplicationStatus = 'pending' | 'approved' | 'rejected';

export interface LeadTraderProfile {
  address: string;
  displayName: string;
  bio: string;
  primarySector: RwaSector | 'crypto';
  xHandle: string | null;
  telegramHandle: string | null;
  telegramGroupUrl: string;
  telegramGroupName: string | null;
  estimatedMembers: number | null;
  focusAssets: string[];
  status: PartnerApplicationStatus;
  verified: boolean;
  rebateRatePct: number;
  reviewedAt: string | null;
  reviewedBy: string | null;
  reviewNote: string | null;
  telegramGroupChatId: string | null;
  appliedAt: string;
  updatedAt: string;
}

export interface LeadProfileStats {
  activeFollowers: number;
  copiedVolumeUsd: number;
  estimatedRebateUsd: number;
  rebateRatePct: number;
}

export interface ApplyLeadInput {
  displayName?: string;
  bio?: string;
  primarySector?: string;
  xHandle?: string;
  telegramHandle?: string;
  telegramGroupUrl: string;
  telegramGroupName?: string;
  estimatedMembers?: number;
  focusAssets?: string[];
}

const PROFILE_PREFIX = 'lead:profile:';
const PROFILE_INDEX_KEY = 'lead:profiles:index';
const TG_GROUP_PREFIX = 'lead:tg-group:';
export const DEFAULT_PARTNER_REBATE_PCT = 50;
export const LEAD_REBATE_RATE_PCT = DEFAULT_PARTNER_REBATE_PCT;
export const MIN_PARTNER_REBATE_PCT = 0;
export const MAX_PARTNER_REBATE_PCT = 80;

const profileKey = (address: string): string => `${PROFILE_PREFIX}${address.toLowerCase()}`;
const tgGroupKey = (chatId: string): string => `${TG_GROUP_PREFIX}${chatId}`;

function normalizeSector(raw?: string): RwaSector | 'crypto' {
  if (!raw) return 'ai_chips';
  const lower = raw.trim().toLowerCase();
  if ((RWA_SECTORS as readonly string[]).includes(lower)) return lower as RwaSector;
  if (lower === 'crypto') return 'crypto';
  return 'ai_chips';
}

function cleanHandle(raw?: string): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^@/, '').slice(0, 48);
  return cleaned.length > 0 ? cleaned : null;
}

export function normalizeTelegramGroupUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
  return `https://${trimmed.replace(/^\/+/, '')}`;
}

export function clampRebateRatePct(raw: number): number {
  const rounded = Math.round(raw);
  return Math.max(MIN_PARTNER_REBATE_PCT, Math.min(MAX_PARTNER_REBATE_PCT, rounded));
}

function hydrateProfile(raw: Partial<LeadTraderProfile> & { address: string }): LeadTraderProfile {
  const status: PartnerApplicationStatus =
    raw.status === 'pending' || raw.status === 'approved' || raw.status === 'rejected'
      ? raw.status
      : raw.verified
        ? 'approved'
        : 'pending';
  const rebateRatePct =
    typeof raw.rebateRatePct === 'number' && Number.isFinite(raw.rebateRatePct)
      ? clampRebateRatePct(raw.rebateRatePct)
      : DEFAULT_PARTNER_REBATE_PCT;
  return {
    address: raw.address.toLowerCase(),
    displayName: raw.displayName ?? `${raw.address.slice(0, 6)}...${raw.address.slice(-4)}`,
    bio: raw.bio ?? '',
    primarySector: normalizeSector(raw.primarySector),
    xHandle: raw.xHandle ?? null,
    telegramHandle: raw.telegramHandle ?? null,
    telegramGroupUrl: raw.telegramGroupUrl ?? '',
    telegramGroupName: raw.telegramGroupName ?? null,
    estimatedMembers: typeof raw.estimatedMembers === 'number' ? raw.estimatedMembers : null,
    focusAssets: Array.isArray(raw.focusAssets) ? raw.focusAssets : [],
    status,
    verified: status === 'approved',
    rebateRatePct,
    reviewedAt: raw.reviewedAt ?? null,
    reviewedBy: raw.reviewedBy ?? null,
    reviewNote: raw.reviewNote ?? null,
    telegramGroupChatId: raw.telegramGroupChatId ?? null,
    appliedAt: raw.appliedAt ?? new Date().toISOString(),
    updatedAt: raw.updatedAt ?? new Date().toISOString(),
  };
}

export async function buildPartnerLinks(address: string): Promise<{
  shareUrl: string;
  botInviteUrl: string | null;
}> {
  const addr = address.toLowerCase();
  const webBase = env.PUBLIC_WEB_URL.replace(/\/+$/, '');
  const refCode = await getOrCreateReferralCode(addr).catch(() => null);
  const refParam = refCode ?? addr;
  const botUsername = env.TELEGRAM_BOT_USERNAME?.replace(/^@+/, '').trim();
  return {
    shareUrl: `${webBase}/?ref=${refParam}`,
    botInviteUrl: botUsername ? `https://t.me/${botUsername}?startgroup=ref_${refParam}` : null,
  };
}

export async function readLeadProfile(address: string): Promise<LeadTraderProfile | null> {
  try {
    const raw = await redis.get(profileKey(address));
    if (!raw) return null;
    return hydrateProfile(JSON.parse(raw) as Partial<LeadTraderProfile> & { address: string });
  } catch (err) {
    logger.warn({ address, err: (err as Error).message }, 'lead-profiles: read failed');
    return null;
  }
}

export async function readLeadProfiles(
  addresses: readonly string[],
): Promise<Map<string, LeadTraderProfile>> {
  const out = new Map<string, LeadTraderProfile>();
  if (addresses.length === 0) return out;
  try {
    const values = await redis.mget(...addresses.map(profileKey));
    values.forEach((raw, idx) => {
      const addr = addresses[idx]?.toLowerCase();
      if (!raw || !addr) return;
      try {
        out.set(
          addr,
          hydrateProfile(JSON.parse(raw) as Partial<LeadTraderProfile> & { address: string }),
        );
      } catch {
        // ignore corrupt entry
      }
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'lead-profiles: mget failed');
  }
  return out;
}

const STATUS_RANK: Record<PartnerApplicationStatus, number> = {
  pending: 0,
  approved: 1,
  rejected: 2,
};

export async function listLeadApplications(): Promise<LeadTraderProfile[]> {
  try {
    const members = await redis.smembers(PROFILE_INDEX_KEY);
    if (members.length === 0) return [];
    const map = await readLeadProfiles(members);
    return [...map.values()].sort((a, b) => {
      const rankDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
      if (rankDiff !== 0) return rankDiff;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'lead-profiles: list applications failed');
    return [];
  }
}

export async function listLeadProfiles(): Promise<LeadTraderProfile[]> {
  const all = await listLeadApplications();
  return all
    .filter((p) => p.status === 'approved')
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export async function getPartnerRebateRate(address: string): Promise<number> {
  const profile = await readLeadProfile(address);
  if (profile && profile.status === 'approved') {
    return profile.rebateRatePct / 100;
  }
  return DEFAULT_PARTNER_REBATE_PCT / 100;
}

export async function getLeadProfileStats(address: string): Promise<LeadProfileStats> {
  const addr = address.toLowerCase();
  const profile = await readLeadProfile(addr);
  const rebateRatePct = profile?.rebateRatePct ?? DEFAULT_PARTNER_REBATE_PCT;
  try {
    const [activeFollowers, volumeAgg] = await Promise.all([
      prisma.follow.count({
        where: { smartMoney: { address: addr }, enabled: true, state: 'active' },
      }),
      prisma.copyTrade.aggregate({
        where: { follow: { smartMoney: { address: addr } }, orderActionStatus: 'ok' },
        _sum: { filledNotionalUsd: true },
      }),
    ]);
    const copiedVolumeUsd = Number(volumeAgg._sum.filledNotionalUsd ?? 0) || 0;
    const feeRate = env.HYPERCOCO_BUILDER_FEE_BPS / 10_000;
    const estimatedRebateUsd = Number(
      (copiedVolumeUsd * feeRate * (rebateRatePct / 100)).toFixed(4),
    );
    return {
      activeFollowers,
      copiedVolumeUsd: Number(copiedVolumeUsd.toFixed(2)),
      estimatedRebateUsd,
      rebateRatePct,
    };
  } catch (err) {
    logger.warn({ address: addr, err: (err as Error).message }, 'lead-profiles: stats failed');
    return {
      activeFollowers: 0,
      copiedVolumeUsd: 0,
      estimatedRebateUsd: 0,
      rebateRatePct,
    };
  }
}

export async function applyAsLeadTrader(
  address: string,
  input: ApplyLeadInput,
): Promise<{
  profile: LeadTraderProfile;
  status: PartnerApplicationStatus;
  rebateRatePct: number;
  shareUrl: string;
  botInviteUrl: string | null;
}> {
  const addr = address.toLowerCase();
  const prev = await readLeadProfile(addr);
  const now = new Date().toISOString();
  const isAlreadyApproved = prev?.status === 'approved';
  const status: PartnerApplicationStatus = isAlreadyApproved ? 'approved' : 'pending';
  const rebateRatePct = isAlreadyApproved
    ? prev.rebateRatePct
    : (prev?.rebateRatePct ?? DEFAULT_PARTNER_REBATE_PCT);

  const fallbackName =
    input.telegramGroupName?.trim() ||
    prev?.displayName ||
    `${addr.slice(0, 6)}...${addr.slice(-4)}`;

  const profile: LeadTraderProfile = {
    address: addr,
    displayName: (input.displayName?.trim() || fallbackName).slice(0, 32),
    bio: (input.bio ?? prev?.bio ?? '').trim().slice(0, 240),
    primarySector: normalizeSector(input.primarySector ?? prev?.primarySector),
    xHandle: cleanHandle(input.xHandle) ?? prev?.xHandle ?? null,
    telegramHandle: cleanHandle(input.telegramHandle) ?? prev?.telegramHandle ?? null,
    telegramGroupUrl: normalizeTelegramGroupUrl(input.telegramGroupUrl),
    telegramGroupName:
      input.telegramGroupName?.trim().slice(0, 80) || prev?.telegramGroupName || null,
    estimatedMembers:
      typeof input.estimatedMembers === 'number' && Number.isFinite(input.estimatedMembers)
        ? Math.max(1, Math.round(input.estimatedMembers))
        : (prev?.estimatedMembers ?? null),
    focusAssets: (input.focusAssets ?? prev?.focusAssets ?? [])
      .map((s) => s.trim().replace(/^xyz:/i, '').toUpperCase())
      .filter((s) => s.length > 0)
      .slice(0, 8),
    status,
    verified: status === 'approved',
    rebateRatePct,
    reviewedAt: isAlreadyApproved ? prev.reviewedAt : null,
    reviewedBy: isAlreadyApproved ? prev.reviewedBy : null,
    reviewNote: isAlreadyApproved ? prev.reviewNote : null,
    telegramGroupChatId: prev?.telegramGroupChatId ?? null,
    appliedAt: prev?.appliedAt ?? now,
    updatedAt: now,
  };

  await redis.set(profileKey(addr), JSON.stringify(profile));
  await redis.sadd(PROFILE_INDEX_KEY, addr);

  if (status === 'approved') {
    await prisma.smartMoney.upsert({
      where: { address: addr },
      create: { address: addr, source: 'verified-lead', isActive: true, lastSyncedAt: new Date() },
      update: { isActive: true },
    });
  }

  const { shareUrl, botInviteUrl } = await buildPartnerLinks(addr);
  return {
    profile,
    status: profile.status,
    rebateRatePct: profile.rebateRatePct,
    shareUrl,
    botInviteUrl,
  };
}

export async function reviewLeadApplication(
  address: string,
  input: {
    status: PartnerApplicationStatus;
    rebateRatePct?: number;
    reviewNote?: string;
    reviewedBy: string;
  },
): Promise<LeadTraderProfile | null> {
  const addr = address.toLowerCase();
  const prev = await readLeadProfile(addr);
  if (!prev) return null;

  const now = new Date().toISOString();
  const updated: LeadTraderProfile = {
    ...prev,
    status: input.status,
    verified: input.status === 'approved',
    rebateRatePct:
      typeof input.rebateRatePct === 'number'
        ? clampRebateRatePct(input.rebateRatePct)
        : prev.rebateRatePct,
    reviewNote:
      input.reviewNote !== undefined
        ? input.reviewNote.trim().slice(0, 300) || null
        : prev.reviewNote,
    reviewedBy: input.reviewedBy.toLowerCase(),
    reviewedAt: now,
    updatedAt: now,
  };

  await redis.set(profileKey(addr), JSON.stringify(updated));
  await redis.sadd(PROFILE_INDEX_KEY, addr);

  if (updated.status === 'approved') {
    await prisma.smartMoney.upsert({
      where: { address: addr },
      create: { address: addr, source: 'verified-lead', isActive: true, lastSyncedAt: new Date() },
      update: { isActive: true },
    });
  }

  return updated;
}

export async function updatePartnerRebateRate(
  address: string,
  rebateRatePct: number,
  reviewedBy: string,
): Promise<LeadTraderProfile | null> {
  const addr = address.toLowerCase();
  const prev = await readLeadProfile(addr);
  if (!prev) return null;

  const now = new Date().toISOString();
  const updated: LeadTraderProfile = {
    ...prev,
    rebateRatePct: clampRebateRatePct(rebateRatePct),
    reviewedBy: reviewedBy.toLowerCase(),
    reviewedAt: now,
    updatedAt: now,
  };

  await redis.set(profileKey(addr), JSON.stringify(updated));
  return updated;
}

export async function bindTelegramGroupChat(
  chatId: string,
  ownerAddress: string,
): Promise<{ chatId: string; ownerAddress: string; approved: boolean; rebateRatePct: number }> {
  const addr = ownerAddress.toLowerCase();
  await redis.set(tgGroupKey(chatId), addr);
  const prev = await readLeadProfile(addr);
  if (prev) {
    const updated: LeadTraderProfile = {
      ...prev,
      telegramGroupChatId: chatId,
      updatedAt: new Date().toISOString(),
    };
    await redis.set(profileKey(addr), JSON.stringify(updated));
    return {
      chatId,
      ownerAddress: addr,
      approved: updated.status === 'approved',
      rebateRatePct: updated.rebateRatePct,
    };
  }
  return {
    chatId,
    ownerAddress: addr,
    approved: false,
    rebateRatePct: DEFAULT_PARTNER_REBATE_PCT,
  };
}

export async function getApprovedPartnerByGroupChat(
  chatId: string,
): Promise<LeadTraderProfile | null> {
  try {
    const ownerAddr = await redis.get(tgGroupKey(chatId));
    if (!ownerAddr) return null;
    const profile = await readLeadProfile(ownerAddr);
    if (!profile || profile.status !== 'approved') return null;
    return profile;
  } catch (err) {
    logger.warn({ chatId, err: (err as Error).message }, 'lead-profiles: group lookup failed');
    return null;
  }
}
