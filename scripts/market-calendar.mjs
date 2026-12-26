// 日历常量由 scripts/sync_live_runtime.py 从经核验公告数据生成。
export const MARKET_CALENDAR = {"version":"cn-a-2026-2027-v1","start":"2026-01-01","end":"2027-12-31","exchanges":["SSE","SZSE","BSE"],"sources":["https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml","https://www.szse.cn/disclosure/notice/general/t20251222_618087.html","https://www.bse.cn/important_news/200027428.html","https://www.sse.com.cn/disclosure/announcement/general/c/c_20261223_10841920.shtml","https://www.szse.cn/English/services/trading/calendar/","https://www.bse.cn/important_news/200030305.html"],"closures":[["2026-01-01","2026-01-04"],["2026-02-15","2026-02-23"],["2026-04-04","2026-04-06"],["2026-05-01","2026-05-05"],["2026-06-19","2026-06-21"],["2026-09-25","2026-09-27"],["2026-10-01","2026-10-07"],["2027-01-01","2027-01-03"],["2027-02-05","2027-02-13"],["2027-04-03","2027-04-05"],["2027-05-01","2027-05-05"],["2027-06-09","2027-06-09"],["2027-09-15","2027-09-15"],["2027-10-01","2027-10-07"]]};
export const MARKET_CALENDAR_ARCHIVES = [{"version":"cn-a-2026-v1","start":"2026-01-01","end":"2026-12-31","exchanges":["SSE","SZSE","BSE"],"sources":["https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml","https://www.szse.cn/disclosure/notice/general/t20251222_618087.html","https://www.bse.cn/important_news/200027428.html"],"closures":[["2026-01-01","2026-01-04"],["2026-02-15","2026-02-23"],["2026-04-04","2026-04-06"],["2026-05-01","2026-05-05"],["2026-06-19","2026-06-21"],["2026-09-25","2026-09-27"],["2026-10-01","2026-10-07"]]}];
const DAY_MS = 86400000;
const OFFSET_MS = 28800000;
/** @param {unknown} value */
export function validCalendar(value, day = null) {
  const match = [MARKET_CALENDAR, ...MARKET_CALENDAR_ARCHIVES].find(item => JSON.stringify(value) === JSON.stringify(item));
  return !!match && (day === null || typeof day === 'string' && day >= match.start && day <= match.end);
}
// 历史日历只核验证据版本；跨年计算统一由最新已核验日历负责。
export function calendarRuntime(calendar) {
  return validCalendar(calendar) ? MARKET_CALENDAR : calendar;
}
export function calendarEvidenceMatches(value, runtime, day) {
  return validCalendar(runtime) ? validCalendar(value, day)
    : !!value && JSON.stringify(value) === JSON.stringify(runtime) && typeof day === 'string' && day >= value.start && day <= value.end;
}
/** @param {string} day */
function tradingDay(day) {
  if (day < MARKET_CALENDAR.start || day > MARKET_CALENDAR.end) return null;
  const weekday = new Date(day + 'T12:00:00+08:00').getUTCDay();
  return weekday !== 0 && weekday !== 6 && !MARKET_CALENDAR.closures.some(([a, b]) => day >= a && day <= b);
}
/** @param {string} day @param {number} direction */
function adjacentTradingDay(day, direction) {
  let stamp = Date.parse(day + 'T00:00:00Z');
  // 公告日历外及超过20个自然日均拒绝，不推测新年度或临时停市。
  for (let i = 0; i < 20; i++) {
    stamp += direction * DAY_MS;
    const candidate = new Date(stamp).toISOString().slice(0, 10);
    const open = tradingDay(candidate);
    if (open === null) return null;
    if (open) return candidate;
  }
  return null;
}
/** @param {number} now @param {unknown} calendar */
export function marketClock(now, calendar) {
  if (!Number.isFinite(now) || !validCalendar(calendar)) return null;
  const local = new Date(now + OFFSET_MS), day = local.toISOString().slice(0, 10);
  const open = tradingDay(day);
  if (open === null) return null;
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const phase = !open || minute < 570 || minute >= 900 ? 'closed'
    : minute >= 690 && minute < 780 ? 'break' : 'trading';
  const quoteDay = open && minute >= 570 ? day : adjacentTradingDay(day, -1);
  return quoteDay ? { day, phase, quoteDay, open } : null;
}
/** @param {{price:number,quote_ts:string}} quote @param {number} now @param {unknown} calendar */
export function calendarQuoteFresh(quote, now, calendar) {
  const clock = marketClock(now, calendar), stamp = Date.parse(quote.quote_ts);
  if (!clock || !Number.isFinite(stamp) || !Number.isFinite(quote.price) || !(quote.price > 0) || stamp > now + 60000) return null;
  const local = new Date(stamp + OFFSET_MS), day = local.toISOString().slice(0, 10);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (day !== clock.quoteDay || !tradingDay(day)) return null;
  if (clock.phase === 'trading') return now - stamp <= 120000 ? 'trading' : null;
  // 午休期间源服务可能更新时间戳；只表示最近报价，不表示午休新成交。
  if (clock.phase === 'break') return minute >= 688 && minute < 780 ? 'break' : null;
  return minute >= 900 && minute < 1080 ? 'closed' : null;
}
/** @param {number} built @param {string} quoteAt @param {unknown} calendar */
export function calendarModelExpiry(built, quoteAt, calendar) {
  if (!Number.isFinite(built) || !validCalendar(calendar, new Date(built + OFFSET_MS).toISOString().slice(0, 10)) || !marketClock(built, calendar)) return null;
  // 只有生成时已核验的完整收盘基线才能跨休市；盘中模型仍保留36小时上限。
  if (calendarQuoteFresh({price:1,quote_ts:quoteAt}, built, calendar) !== 'closed') return built + 36 * 3600000;
  const day = new Date(Date.parse(quoteAt) + OFFSET_MS).toISOString().slice(0, 10);
  const next = adjacentTradingDay(day, 1);
  return next ? Date.parse(next + 'T09:30:00+08:00') : null;
}
/** @param {number} built @param {string} quoteAt @param {number} now @param {unknown} calendar */
export function closedBaseline(built, quoteAt, now, calendar) {
  const expiry = calendarModelExpiry(built, quoteAt, calendar);
  return expiry !== null && built <= now + 60000 && now < expiry
    && now - built <= 20 * DAY_MS
    && calendarQuoteFresh({price:1,quote_ts:quoteAt}, built, calendar) === 'closed'
    && calendarQuoteFresh({price:1,quote_ts:quoteAt}, now, calendar) === 'closed';
}
