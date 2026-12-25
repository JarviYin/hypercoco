import { decryptAgentKey, reEncryptIfLegacy } from '../lib/crypto.js';
import { prisma } from '../lib/db.js';
import { logger } from '../lib/logger.js';

/**
 * Decrypt an agent key and opportunistically migrate legacy v1 ciphertext to
 * the dedicated v2 secret. The compare-and-set prevents an older request from
 * overwriting a concurrently rotated key.
 */
export async function loadAndUpgradeAgentKey(input: {
  userId: string;
  encryptedKey: string;
}): Promise<`0x${string}`> {
  const plaintext = decryptAgentKey(input.encryptedKey) as `0x${string}`;
  const upgraded = reEncryptIfLegacy(input.encryptedKey);
  if (upgraded !== input.encryptedKey) {
    try {
      const result = await prisma.user.updateMany({
        where: { id: input.userId, agentKmsKeyId: input.encryptedKey },
        data: { agentKmsKeyId: upgraded },
      });
      logger.info(
        { userId: input.userId, migrated: result.count === 1 },
        'agent key legacy encryption migration checked',
      );
    } catch (error) {
      // The key is already decrypted for this request, so a transient migration
      // write failure must not turn into a trading outage. It will retry on the
      // next access and never logs ciphertext or plaintext.
      logger.warn({ userId: input.userId, err: error }, 'agent key migration deferred');
    }
  }
  return plaintext;
}
