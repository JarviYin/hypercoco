export interface HumanizedHlError {
  code: string;
  message: string;
  nextAction?: 'fund' | 'remove_old_agent' | 'retry';
}

/** Never leak cryptic protocol errors directly into the onboarding journey. */
export function humanizeOnboardingHlError(raw: string): HumanizedHlError {
  if (raw.includes('Must deposit before performing actions')) {
    return {
      code: 'ACCOUNT_NOT_FUNDED',
      message: 'Hyperliquid 账户尚未入金。请先完成入金并等待到账，再启用 Agent 交易权限。',
      nextAction: 'fund',
    };
  }
  if (raw.includes('Too many extra agents')) {
    return {
      code: 'AGENT_LIMIT_REACHED',
      message:
        'Hyperliquid API Wallet 数量已达上限。请在 Hyperliquid → More → API 删除一个不再使用的 API Wallet，然后重试。',
      nextAction: 'remove_old_agent',
    };
  }
  return {
    code: 'HL_REJECTED',
    message: 'Hyperliquid 暂时未接受本次授权。请稍后重试；若问题持续，请联系 HyperCoco 支持。',
    nextAction: 'retry',
  };
}
