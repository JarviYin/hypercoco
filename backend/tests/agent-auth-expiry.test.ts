import { describe, expect, it } from 'vitest';
import { agentAuthReminderMessage, reminderThreshold } from '../src/workers/agent-auth-expiry.js';

describe('agent-auth-expiry reminder helpers', () => {
  it('picks the most recent reminder milestone within the 7-day window', () => {
    expect(reminderThreshold(8)).toBeNull();
    expect(reminderThreshold(7)).toBe(7);
    expect(reminderThreshold(6)).toBe(3); // 7-day milestone already past
    expect(reminderThreshold(4)).toBe(3);
    expect(reminderThreshold(3)).toBe(3);
    expect(reminderThreshold(2)).toBe(1);
    expect(reminderThreshold(1)).toBe(1);
    expect(reminderThreshold(0)).toBeNull(); // expired → handled separately
  });

  it('builds actionable zh/en messages for expiring and expired agents', () => {
    const customWebUrl = 'https://selfhost.example.test';
    const expiringZh = agentAuthReminderMessage('zh', 3, customWebUrl);
    expect(expiringZh).toContain('剩 3 天');
    expect(expiringZh).toContain('https://selfhost.example.test/onboard');

    const expiringEn = agentAuthReminderMessage('en', 7, customWebUrl);
    expect(expiringEn).toContain('7d');
    expect(expiringEn).toContain('https://selfhost.example.test/onboard');

    const expiredZh = agentAuthReminderMessage('zh', null, customWebUrl);
    expect(expiredZh).toContain('已过期或被清除');
    expect(expiredZh).toContain('https://selfhost.example.test/onboard');

    const expiredEn = agentAuthReminderMessage('en', 0, customWebUrl);
    expect(expiredEn).toContain('expired or been removed');
    expect(expiredEn).toContain('https://selfhost.example.test/onboard');
  });
});
