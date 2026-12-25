import i18n from '@/i18n'

/**
 * Validate a user-entered money amount (order size, price, deposit, withdraw,
 * margin, TP/SL). Rejects NaN/Infinity and anything <= 0 — previously it only
 * caught NaN, so 0, negative, and fat-finger values passed through to live
 * on-chain actions. Every money field in the app routes through here.
 */
export const checkAmount = (amount: number) => {
    const n = Number(amount)
    if (amount === null || amount === undefined || Number.isNaN(n) || !Number.isFinite(n)) {
        throw new Error(i18n.global.t('errEnterValidNumber'))
    }
    if (n <= 0) {
        throw new Error(i18n.global.t('errAmountPositive'))
    }

    return true
}

export const checkIsRejected = (error: any) => {
    if (error instanceof Error) {
        if ((error as Error & { code: number })?.code === 4001 || (error as Error & { code: string })?.code === 'ACTION_REJECTED') {
            return true
        }

        if ((error as Error & { info: any })?.info?.error?.code === 4001) {
            return true
        }
    }
    return false
}
