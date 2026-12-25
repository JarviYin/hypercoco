import { ElMessageBox } from 'element-plus'

/** A separate consent step before every browser-wallet value movement. */
export async function confirmWalletTransfer(input: { amount: number; source: string; destination: string }): Promise<string> {
  if (!Number.isFinite(input.amount) || input.amount < 0.000001 || input.amount > Number.MAX_SAFE_INTEGER / 1e6) {
    throw new Error('Invalid USDC amount')
  }
  const [whole, fraction = ''] = input.amount.toString().split('.')
  const amount = `${whole}.${fraction.padEnd(6, '0').slice(0, 6)}`
  const zh = typeof document !== 'undefined' && document.documentElement.lang.toLowerCase().startsWith('zh')
  const message = zh
    ? `将转移 ${amount} USDC\n来源：${input.source}\n目标：${input.destination}\n请在钱包弹窗中再次核对金额和网络。`
    : `Transfer ${amount} USDC\nFrom: ${input.source}\nTo: ${input.destination}\nVerify the amount and network again in your wallet.`
  await ElMessageBox.confirm(
    message,
    zh ? '确认资金操作' : 'Confirm fund movement',
    { confirmButtonText: zh ? '继续' : 'Continue', cancelButtonText: zh ? '取消' : 'Cancel', type: 'warning', distinguishCancelAndClose: true },
  )
  return amount
}
