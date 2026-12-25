import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { env } from './env.js';

/**
 * Symmetric encryption for Agent Wallet private keys before they hit Postgres.
 * AES-256-GCM with a per-message random IV.
 *
 * Versioned master key (security debt fix 2026-06-18):
 *  - v1: master key scrypt-derived from JWT_SECRET. JWT_SECRET is ALSO used for
 *    session tokens + TG link HMAC, so a JWT_SECRET leak/rotation used to expose
 *    every agent key (single point of full compromise).
 *  - v2: master key scrypt-derived from a DEDICATED AGENT_KEY_ENC_SECRET, so the
 *    signing-key store no longer shares a secret with auth.
 *
 * New keys always use v2. EXISTING v1 blobs ALWAYS decrypt with the JWT_SECRET-derived key, so setting
 * the new env never locks anyone out. Optionally re-encrypt v1→v2 on access via
 * reEncryptIfLegacy(). Stored format: `<ver>:<iv_hex>:<tag_hex>:<ct_hex>`.
 */

const ALGO = 'aes-256-gcm';
const KEY_LEN = 32;
const IV_LEN = 12; // 96 bits, GCM recommended
const TAG_LEN = 16;
const SALT_V1 = 'hypercoco-agent-key-v1';
const SALT_V2 = 'hypercoco-agent-key-v2';

let cachedV1: Buffer | null = null;
let cachedV2: Buffer | null = null;

function masterKeyV1(): Buffer {
  if (!cachedV1) cachedV1 = scryptSync(env.JWT_SECRET, SALT_V1, KEY_LEN);
  return cachedV1;
}

function masterKeyV2(): Buffer {
  if (!env.AGENT_KEY_ENC_SECRET) {
    throw new Error('AGENT_KEY_ENC_SECRET not set — cannot derive v2 agent-key master key');
  }
  if (!cachedV2) cachedV2 = scryptSync(env.AGENT_KEY_ENC_SECRET, SALT_V2, KEY_LEN);
  return cachedV2;
}

/** Master key for DECRYPTING a blob of the given version. */
function decryptionKey(version: string): Buffer {
  if (version === 'v1') return masterKeyV1();
  if (version === 'v2') return masterKeyV2();
  throw new Error(`Unknown agent-key blob version: ${version}`);
}

export function encryptAgentKey(plaintext: string): string {
  const key = masterKeyV2();
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2:${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptAgentKey(blob: string): string {
  const parts = blob.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted agent key (expected ver:iv:tag:ct)');
  }
  const [version, ivHex, tagHex, ctHex] = parts;
  if (!version || !ivHex || !tagHex || !ctHex) {
    throw new Error('Malformed encrypted agent key (empty section)');
  }
  const parseHex = (label: string, value: string, expectedBytes?: number): Buffer => {
    if (!/^[0-9a-f]+$/i.test(value) || value.length % 2 !== 0) {
      throw new Error(`Malformed encrypted agent key (${label} is not valid hex)`);
    }
    const decoded = Buffer.from(value, 'hex');
    if (expectedBytes != null && decoded.length !== expectedBytes) {
      throw new Error(`Malformed encrypted agent key (${label} has invalid length)`);
    }
    return decoded;
  };
  const iv = parseHex('iv', ivHex, IV_LEN);
  const tag = parseHex('tag', tagHex, TAG_LEN);
  const ciphertext = parseHex('ciphertext', ctHex);
  const decipher = createDecipheriv(ALGO, decryptionKey(version), iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

/** True if a blob is legacy v1 and a v2 secret is available to upgrade it. */
export function isLegacyAgentKey(blob: string): boolean {
  return blob.startsWith('v1:') && !!env.AGENT_KEY_ENC_SECRET;
}

/**
 * Re-encrypt a v1 blob as v2 when possible (lazy migration helper). Returns the
 * input unchanged if it's already v2 or no v2 secret is configured. Callers that
 * persist the agent key can opportunistically upgrade rows on access.
 */
export function reEncryptIfLegacy(blob: string): string {
  if (!isLegacyAgentKey(blob)) return blob;
  return encryptAgentKey(decryptAgentKey(blob));
}
