import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  decryptAgentKey: vi.fn(),
  reEncryptIfLegacy: vi.fn(),
  updateMany: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('../src/lib/crypto.js', () => ({
  decryptAgentKey: mocks.decryptAgentKey,
  reEncryptIfLegacy: mocks.reEncryptIfLegacy,
}));
vi.mock('../src/lib/db.js', () => ({
  prisma: { user: { updateMany: mocks.updateMany } },
}));
vi.mock('../src/lib/logger.js', () => ({
  logger: { info: mocks.info, warn: mocks.warn },
}));

import { loadAndUpgradeAgentKey } from '../src/live-agent/agent-key.js';

describe('agent-key lazy migration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.decryptAgentKey.mockReturnValue(`0x${'1'.repeat(64)}`);
  });

  it('does not write when ciphertext is already current', async () => {
    mocks.reEncryptIfLegacy.mockReturnValue('v2:current');
    await expect(
      loadAndUpgradeAgentKey({ userId: 'user-1', encryptedKey: 'v2:current' }),
    ).resolves.toBe(`0x${'1'.repeat(64)}`);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('upgrades legacy ciphertext with a compare-and-set write', async () => {
    mocks.reEncryptIfLegacy.mockReturnValue('v2:upgraded');
    mocks.updateMany.mockResolvedValue({ count: 1 });
    await loadAndUpgradeAgentKey({ userId: 'user-1', encryptedKey: 'v1:legacy' });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', agentKmsKeyId: 'v1:legacy' },
      data: { agentKmsKeyId: 'v2:upgraded' },
    });
  });

  it('keeps the current request usable when the migration write is unavailable', async () => {
    mocks.reEncryptIfLegacy.mockReturnValue('v2:upgraded');
    mocks.updateMany.mockRejectedValue(new Error('database unavailable'));
    await expect(
      loadAndUpgradeAgentKey({ userId: 'user-1', encryptedKey: 'v1:legacy' }),
    ).resolves.toBe(`0x${'1'.repeat(64)}`);
    expect(mocks.warn).toHaveBeenCalled();
  });
});
