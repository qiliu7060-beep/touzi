/** @param {unknown} code */
export function supportedPriceCode(code) {
  // 沪深普通A股与科创板/创业板代码前缀，排除指数、基金、B股与存托凭证。
  return typeof code === 'string' && /^(?:00[0-3]|30[01]|60[0135]|688)\d{3}$/.test(code);
}
