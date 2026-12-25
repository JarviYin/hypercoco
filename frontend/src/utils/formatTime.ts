import dayjs from "dayjs";

export const formatTime = (timestamp: number) => {
    return dayjs(timestamp).format('YYYY/MM/DD HH:mm:ss')
}

// Compact form for cramped mobile list cells (~88px wide): the full 19-char
// timestamp wraps to 2-3 lines there. Full precision stays in the expanded card.
export const formatTimeShort = (timestamp: number) => {
    return dayjs(timestamp).format('MM/DD HH:mm')
}
