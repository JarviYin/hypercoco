import { randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from './db.js';

// Unambiguous uppercase set (no 0/O/1/I/L) → easy to read/type/share. 5 chars ≈ 28^5 ≈ 17M codes.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LEN = 5;

function randomCode(): string {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

/**
 * Return the user's short shareable referral code, generating + persisting one on first use.
 * Race-safe (updateMany guarded on referralCode IS NULL) and retries on the rare unique collision.
 * Returns null only if the address has no User row.
 */
export async function getOrCreateReferralCode(address: string): Promise<string | null> {
  const addr = address.toLowerCase();
  const u = await prisma.user.findUnique({
    where: { address: addr },
    select: { referralCode: true },
  });
  if (!u) return null;
  if (u.referralCode) return u.referralCode;

  for (let i = 0; i < 6; i++) {
    const code = randomCode();
    try {
      const res = await prisma.user.updateMany({
        where: { address: addr, referralCode: null },
        data: { referralCode: code },
      });
      if (res.count === 1) return code;
      // Someone set it concurrently — return whatever is now stored.
      const again = await prisma.user.findUnique({
        where: { address: addr },
        select: { referralCode: true },
      });
      if (again?.referralCode) return again.referralCode;
    } catch (err) {
      // Unique collision on referralCode → try a fresh code; anything else is a real error.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue;
      throw err;
    }
  }
  return null; // astronomically unlikely (6 collisions in a row)
}

/** Resolve a referral ref (short code OR raw address) to the referrer's lowercase address. */
export async function resolveReferrerAddress(ref: string): Promise<string | null> {
  const trimmed = ref.trim();
  if (/^0x[a-fA-F0-9]{40}$/.test(trimmed)) return trimmed.toLowerCase();
  const owner = await prisma.user.findUnique({
    where: { referralCode: trimmed.toUpperCase() },
    select: { address: true },
  });
  return owner?.address ?? null;
}
