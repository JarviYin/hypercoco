const useTpSl = () => {
  const getTakeProfitPriceFromGainPercent = (
    tpGainPercent: number,
    markPx: number,
    leverage: number,
    isLong: boolean
  ) => {
    if (!markPx || markPx <= 0) return "-";
    if (!leverage) return "-";
    if (!tpGainPercent || isNaN(tpGainPercent)) return "-";
    // 返回值保持和markPrice相同的位数
    const markPriceDecimals = markPx.toString().split(".")[1]?.length || 0;
    return Number(
      (isLong ? markPx + markPx * (tpGainPercent / leverage / 100) : markPx - markPx * (tpGainPercent / leverage / 100)).toFixed(
        markPriceDecimals
      )
    );
  };

  const getStopLossPriceFromLossPercent = (
    slLossPercent: number,
    markPx: number,
    leverage: number,
    isLong: boolean
  ) => {
    if (!markPx || markPx <= 0) return "-";
    if (!leverage) return "-";
    if (!slLossPercent || isNaN(slLossPercent)) return "-";
    // 返回值保持和markPrice相同的位数
    const markPriceDecimals = markPx.toString().split(".")[1]?.length || 0;
    return Number(
      (isLong ? markPx - markPx * (slLossPercent / leverage / 100) : markPx + markPx * (slLossPercent / leverage / 100)).toFixed(
        markPriceDecimals
      )
    );
  };

  const getTakeProfitGainPercentFromPrice = (
    tpPrice: number,
    markPx: number,
    leverage: number,
    isLong: boolean
  ) => {
    if (!markPx || markPx <= 0) return "-";
    if (!leverage) return "-";
    if (!tpPrice || isNaN(tpPrice)) return "-";
    // if (tpPrice <= markPx) return '-'
    return Math.floor(((isLong ? tpPrice - markPx : markPx - tpPrice) / markPx) * leverage * 100);
  };

  const getStopLossLossPercentFromPrice = (
    slPrice: number,
    markPx: number,
    leverage: number,
    isLong: boolean
  ) => {
    if (!markPx || markPx <= 0) return "-";
    if (!leverage) return "-";
    if (!slPrice || isNaN(slPrice)) return "-";
    // if (slPrice >= markPx) return '-'
    return Math.floor(((isLong ? markPx - slPrice : slPrice - markPx) / markPx) * leverage * 100);
  };

  const checkTpSl = (tpPrice: number, slPrice: number, orderPx: number, isLong: boolean, isFromPosition = false) => {
    if (!orderPx || orderPx <= 0) throw new Error("Order price is invalid");
    if (tpPrice) {
      if (isNaN(tpPrice)) {
        throw new Error("TP price is invalid");
      }
      if (isLong ? tpPrice <= orderPx : tpPrice >= orderPx) {
        const priceText = isFromPosition ? "Mark price" : "Order price";
        const msg = isLong ? "TP price should be greater than " + priceText : "TP price should be less than " + priceText;
        throw new Error(msg);
      }
    }
    if (slPrice) {
      if (isNaN(slPrice)) {
        throw new Error("SL price is invalid");
      }
      if (isLong ? slPrice >= orderPx : slPrice <= orderPx) {
        const priceText = isFromPosition ? "Mark price" : "Order price";
        const msg = isLong ? "SL price should be less than " + priceText : "SL price should be greater than " + priceText;
        throw new Error(msg);
      }
    }
    return true;
  };

  return {
    getTakeProfitPriceFromGainPercent,
    getStopLossPriceFromLossPercent,
    getTakeProfitGainPercentFromPrice,
    getStopLossLossPercentFromPrice,
    checkTpSl,
  };
};

export default useTpSl;
