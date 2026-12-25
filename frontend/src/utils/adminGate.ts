/** User-facing copy for CEO / admin pages when /api/admin/* is gated. */

export type AdminGateKind = 'need-connect' | 'need-sign' | 'forbidden' | 'other';

export interface AdminGateCopy {
  kind: AdminGateKind;
  title: string;
  actionLabel: string | null;
}

/**
 * Map a failed admin fetch to what the founder can do next.
 * 401 with a connected wallet means the SIWE JWT is missing/expired — not
 * that the address is off the allowlist (that is 403).
 */
export function adminGateCopy(input: {
  status?: number;
  walletConnected: boolean;
  fallback?: string;
  lang?: 'en' | 'zh';
}): AdminGateCopy {
  const en = input.lang === 'en';
  if (input.status === 403) {
    return {
      kind: 'forbidden',
      title: en ? 'This account does not have admin access.' : '当前账户没有管理员权限。',
      actionLabel: null,
    };
  }
  if (input.status === 401 || input.status == null) {
    if (!input.walletConnected) {
      return {
        kind: 'need-connect',
        title: en ? 'Connect your wallet and sign in to view the console.' : '请先连接钱包并完成签名。',
        actionLabel: null,
      };
    }
    return {
      kind: 'need-sign',
      title: en ? 'Wallet connected. Sign in to unlock the operations console.' : '钱包已连接，完成签名后就能打开看板。',
      actionLabel: en ? 'Sign In' : '完成签名',
    };
  }
  return {
    kind: 'other',
    title: input.fallback || (en ? 'Unable to load data right now. Please try again.' : '暂时无法加载数据，请稍后重试。'),
    actionLabel: null,
  };
}
