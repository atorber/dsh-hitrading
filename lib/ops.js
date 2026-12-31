// 单一真相源：A股操作，Agent 工具与 HTTP 路由（客户端面板）共用。
import { randomUUID } from 'node:crypto';
import { normalizeSymbols } from './symbol.js';
import { getQuotes } from './quotes.js';
import { getKline } from './kline.js';
import { TtlCache } from './cache.js';
import { ma, macd, rsi, kdj, last } from './indicators.js';
import { getMarketTop } from './market.js';
import { suggestStocks } from './suggest.js';
import { getNews, getAnnouncements, getLhb } from './news.js';
import { runBacktest, strategies } from './backtest.js';
import { getMarketEnergy, getMarketEnergyIntraday } from './energy.js';
import { getPowerful, getTradeDates } from './powerful.js';
import { getLimitUp } from './limitup.js';
import { getAuction } from './auction.js';
import { getWeibos } from './weibo.js';
import { syncConfigGet, syncConfigSet, syncTest, syncPush, syncPull, syncRollback } from './sync.js';
import { versionInfo } from './version.js';

/** T-n 涨跌幅的周期集合：T-n = 最新价较 T-(n+1) 日收盘的累计涨跌幅（近 n+1 个交易日，T-1 即近 2 日累计）。 */
export const PCT_N = [1, 2, 3, 4, 5, 10, 15, 20, 30];

/**
 * 日K收盘缓存：T-n 基准都是已收盘价，盘中不会变化，取到一次当天即可一直用。
 * 结果同时落库（kbars 表，只存当天）：页面服务与 Agent 两个进程共用，重启后也不必重取。
 */
const klineCache = new TtlCache();
const KLINE_TTL_MS = 30 * 60_000;
let kbarsTable = null; // tables.kbars：{ fetchedAt, bars }

const bjDate = (ts) => new Date(ts + 8 * 3600_000).toISOString().slice(0, 10);

/** 取最近 31 根日K（内存缓存 → 当天落库结果 → 新浪）；失败返回 []。 */
async function closeBars(code) {
  const cached = klineCache.get(code);
  if (cached) return cached;
  if (kbarsTable) {
    try {
      const saved = kbarsTable.get(code);
      if (saved && bjDate(saved.fetchedAt) === bjDate(Date.now()) && Array.isArray(saved.bars) && saved.bars.length) {
        klineCache.set(code, saved.bars, KLINE_TTL_MS);
        return saved.bars;
      }
    } catch { /* 读库失败不影响取数 */ }
  }
  try {
    const n = normalizeSymbols([code])[0];
    if (!n) return [];
    const { bars } = await getKline(n, { period: 'day', limit: PCT_N[PCT_N.length - 1] + 2 });
    // 取到但为空（新股、停牌等）：只短暂缓存，稍后还会重试；不落库
    if (!bars.length) {
      klineCache.set(code, bars, 10 * 60_000);
      return bars;
    }
    klineCache.set(code, bars, KLINE_TTL_MS);
    if (kbarsTable) {
      try { kbarsTable.put(code, { fetchedAt: Date.now(), bars }); } catch { /* 写库失败不影响返回 */ }
    }
    return bars;
  } catch {
    return [];
  }
}

/** 行情时间戳（腾讯 p[30]，形如 20261201140033）→ YYYY-MM-DD；无法解析返回 null。 */
function quoteDateOf(time) {
  const s = String(time ?? '').replace(/\D/g, '');
  if (s.length < 8) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/**
 * T-n 涨跌幅（%）：最新价较 T-(n+1) 收盘的累计涨跌幅（近 n+1 个交易日，T-1 = (现价−T-2收盘)/T-2收盘）。
 * lastIsT：bars 最后一根是否已包含最新交易日 T。新浪日 K 盘中常不含今日 bar（最后一根是 T-1），
 * 需用行情时间戳与 bar 日期比对判定基准位置：含 T → 基准 = bars[len-2-n]；不含 → 基准 = bars[len-1-n]。
 * 停牌 / 非交易日时行情时间与最后一根 bar 同日，自然落入「含 T」分支。
 */
function pctNOf(price, bars, n, lastIsT = true) {
  if (price == null || !bars.length) return null;
  const idx = bars.length - (lastIsT ? 2 : 1) - n; // 基准 = T-(n+1) 收盘
  if (idx < 0) return null;
  const base = bars[idx].close;
  if (!base) return null;
  return +(((price - base) / base) * 100).toFixed(2);
}

/** 小并发批量执行（避免把数据源打限流）。 */
async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

const SORT_MAP = { amount: '成交额', changepercent: '涨跌幅', turnoverratio: '换手率', mktcap: '总市值' };

/** 自选股关注度分级。 */
export const TIERS = { basic: '基础股', selected: '精选股', trading: '交易股' };
/** 未知/缺失一律视为基础股（兼容旧数据）。 */
export const normalizeTier = (t) => (t && Object.prototype.hasOwnProperty.call(TIERS, t) ? t : 'basic');

/** 领域分类（单选，可空）：大金融 / 消费 / 周期 / 科技。 */
export const DOMAINS = { finance: '大金融', consumer: '消费', cyclical: '周期', tech: '科技' };
/** 空/未知 → ''（未分类）。 */
export const normalizeDomain = (d) => (d && Object.prototype.hasOwnProperty.call(DOMAINS, d) ? d : '');

/** 标签规范化：接受数组或逗号/空格分隔字符串；去空白、去重、单个≤12字、每只≤10个。 */
export function normalizeTags(raw) {
  const list = Array.isArray(raw) ? raw : raw == null ? [] : String(raw).split(/[,，;；、\s]+/);
  const out = [];
  for (const t of list) {
    const s = String(t).trim().slice(0, 12);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= 10) break;
  }
  return out;
}
/** 工具输出要求无损 JSON：丢掉 undefined 字段。 */
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

async function namesFor(codes) {
  const syms = normalizeSymbols(codes);
  if (!syms.length) return new Map();
  try {
    const { quotes } = await getQuotes(syms);
    return new Map(quotes.map((q) => [q.code, q.name]));
  } catch {
    return new Map();
  }
}

const CODE_INPUT_RE = /^(?:(?:sh|sz|bj)[.\-_]?)?\d{6}(?:\.(?:sh|sz|ss|bj))?$/i;
const normStockName = (s) => String(s ?? '').replace(/[\s\u3000]+/g, '').replace(/[-－]/g, '').toUpperCase();
const ambiguousStockError = (r) => new Error(`「${r.query}」匹配到多只股票（${r.candidates.slice(0, 5).map((c) => `${c.code} ${c.name}`).join('、')}），请使用完整名称或 6 位代码`);

/**
 * 将代码或股票名称/拼音解析为规范化 A股代码；多候选且无精确/唯一命中时不猜测，返回 ambiguous 与候选列表。
 */
async function resolveStockSymbol(rawInput, tables, { preferHeld = false } = {}) {
  const raw = String(rawInput ?? '').trim();
  if (!raw) throw new Error('请提供有效的 A股代码或股票名称');
  if (CODE_INPUT_RE.test(raw)) {
    const norm = normalizeSymbols([raw])[0];
    if (norm) return { norm, name: null, resolvedFrom: 'code' };
  }
  const normRaw = normStockName(raw);
  if (normRaw && tables?.positions?.entries) {
    for (const [c, r] of tables.positions.entries()) {
      if (r?.name && normStockName(r.name) === normRaw) {
        const norm = normalizeSymbols([c])[0];
        if (norm) return { norm, name: r.name, resolvedFrom: 'positions' };
      }
    }
  }
  if (normRaw && tables?.watchlist?.entries) {
    for (const [c, r] of tables.watchlist.entries()) {
      if (r?.name && normStockName(r.name) === normRaw) {
        const norm = normalizeSymbols([c])[0];
        if (norm) return { norm, name: r.name, resolvedFrom: 'watchlist' };
      }
    }
  }
  const hits = await suggestStocks(raw, { count: 6 }).catch(() => []);
  if (hits.length) {
    const exact = normRaw ? hits.find((h) => normStockName(h.name) === normRaw) : null;
    if (exact) {
      const norm = normalizeSymbols([exact.code])[0];
      if (norm) return { norm, name: exact.name, resolvedFrom: 'suggest' };
    }
    if (hits.length === 1) {
      const norm = normalizeSymbols([hits[0].code])[0];
      if (norm) return { norm, name: hits[0].name, resolvedFrom: 'suggest' };
    }
    if (preferHeld && tables?.positions) {
      const heldHits = hits.filter((h) => (tables.positions.get(h.code)?.shares || 0) > 0);
      if (heldHits.length === 1) {
        const norm = normalizeSymbols([heldHits[0].code])[0];
        if (norm) return { norm, name: heldHits[0].name, resolvedFrom: 'positions' };
      }
    }
    return {
      ambiguous: true,
      query: raw,
      candidates: hits.map((h) => ({ code: h.code, name: h.name, market: h.market })),
    };
  }
  const fallback = normalizeSymbols([raw])[0];
  if (fallback) return { norm: fallback, name: null, resolvedFrom: 'code' };
  throw new Error(`未找到股票「${raw}」，请确认名称或改用 6 位代码`);
}

/** 给记录补上实时价格与涨跌幅（写入类响应也用得上）。 */
async function enrichWithQuotes(items) {
  if (!items.length) return items;
  const quotes = await getQuotes(normalizeSymbols(items.map((i) => i.symbol))).catch(() => ({ quotes: [] }));
  const qmap = new Map(quotes.quotes.map((q) => [q.code, q]));
  return items.map((r) => {
    const q = qmap.get(r.symbol);
    return compact({ ...r, price: q?.price ?? null, pctChange: q?.pctChange ?? null });
  });
}

/**
 * @param {string} op 操作名
 * @param {object} args 参数
 * @param {{watchlist:any, positions:any, alerts:any}} tables domain 表
 */
// ---------- 模拟仓交易（纯本地记账，不接券商） ----------
// 现金账户：tables.cash 单行 key='account'，{ cash, initial, updatedAt }。
// 首次访问时初始化：可用现金 = 171 万；参考初始投入 = 171 万 + 既有持仓成本（迁移部分按成本价折算）。
// 成本口径：摊薄成本。每笔成交（买入/卖出）后按新订单重算成本价 =（累计买入金额 − 累计卖出金额）/ 当前股数，
// 卖出盈利会摊低剩余持仓成本、亏损摊高（与主流券商模拟盘一致）；这样「总资产 − 初始投入 = 累计盈亏」恒等式严格成立。
// 当日盈亏：按成交订单分段计算（见 portfolio.list 内注释），今日买入部分用成交价而非昨收。
// 成交流水：tables.trades 存 { id, time, symbol, name, side, price, shares, amount }，portfolio.trades 按时间倒序读。
const CASH_KEY = 'account';
const INITIAL_CASH = 1_710_000; // 模拟仓初始可用资金（元）
const seedCostOf = (tables) => {
  let seedCost = 0;
  for (const k of tables.positions.keys()) {
    const r = tables.positions.get(k);
    if (r?.shares && r?.costPrice) seedCost += r.shares * r.costPrice;
  }
  return seedCost;
};
const cashOf = (tables) => {
  const cur = tables.cash?.get(CASH_KEY);
  if (cur) return cur;
  // 可用现金 171 万；既有持仓按成本价折算进「初始投入」参考值（一次性迁移，不重复计入现金）
  const initial = +(INITIAL_CASH + seedCostOf(tables)).toFixed(2);
  const acct = { cash: INITIAL_CASH, initial, updatedAt: new Date().toISOString() };
  tables.cash?.put(CASH_KEY, acct);
  return acct;
};
// 账户六项数据口径（用户定义）：
//   现金 cash / 初始资金 initial —— 录入值，可直接修正（portfolio.setCash / portfolio.setInitial）；
//   持仓市值 = Σ 现价×股数；总资产 = 现金 + 持仓市值 —— 均由计算得出，不单独落盘、不可直接修正；
//   持仓浮盈 openPnl = Σ仅在持行(现价 − 成本价)×股数 —— 锚成本口径，实时价驱动；
//   已兑现 realizedPnl = 总资产 − 持仓浮盈 − 初始资金 = 累计盈亏 − 持仓浮盈（已实现部分，正数=盈利），不可直接修正。
//   （持仓浮盈为负数时取相反数计入，等价于「总资产 + 持仓浮盈的相反数 − 初始资金」）
//   恒等：已兑现 + 持仓浮盈 = 累计盈亏 = 总资产 − 初始资金。
const stripLegacyRealized = (acct) => {
  if (!acct) return acct;
  const { realizedPnl: _r, realizedAdjustment: _a, realizedSeededAt: _s, realizedAdjustedAt: _t, ...rest } = acct;
  return rest;
};
const pushTrade = (tables, t) => {
  if (!tables.trades) return;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  tables.trades.put(id, { id, time: new Date().toISOString(), ...t });
};
// 北京时区日期（YYYY-MM-DD）：流水时间统一转北京时间再与「今天」比较
const bjDay = (iso) => {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  return new Date(t + 8 * 3600_000).toISOString().slice(0, 10);
};
const bjHm = (iso) => {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  return new Date(t + 8 * 3600_000).toISOString().slice(11, 16);
};
// UTC ISO → 北京时间字符串（YYYY-MM-DD HH:mm:ss）。流水/预警/同步等记录一律按 UTC ISO 存储
//（数据口径正确），展示层必须经过本函数转北京时间显示；end/start 控制截取（紧凑格式传 (16, 5) 得 'MM-DD HH:mm'）。
export const bjStamp = (iso, end = 19, start = 0) => {
  const t = new Date(iso ?? '').getTime();
  if (!Number.isFinite(t)) return '';
  return new Date(t + 8 * 3600_000).toISOString().slice(start, end).replace('T', ' ');
};
// 水位对照指数：与账户当日盈亏水位做同口径比较的基准指数（返回 indexWaters[key]）。
// secid 为东财格式（1.=沪市 0.=深市）。账户持仓以科创板/创业板成长股为主时，科创50/创业板指比沪深300 更具代表性。
export const INDEX_WATER_DEFS = [
  { key: 'hs300', name: '沪深300', secid: '1.000300' },
  { key: 'kcb50', name: '科创50', secid: '1.000688' },
  { key: 'cybz', name: '创业板指', secid: '0.399006' },
];
// 指数分时标准下标→交易分钟兜底映射（0..120=09:30..11:30，121..240=13:01..15:00）
const indexMinuteAt = (i) => (i <= 120 ? 570 + i : 781 + (i - 121));
// 当日成交聚合：tables.trades 中北京时间等于今天的买卖，按代码汇总股数与金额
const todayTradesOf = (tables) => {
  const today = bjDay(new Date().toISOString());
  const map = new Map();
  for (const k of (tables.trades?.keys?.() || [])) {
    const t = tables.trades.get(k);
    if (!t || bjDay(t.time) !== today || !t.symbol) continue;
    const agg = map.get(t.symbol) || { buyShares: 0, buyAmount: 0, sellShares: 0, sellAmount: 0 };
    if (t.side === 'buy') { agg.buyShares += t.shares || 0; agg.buyAmount += t.amount || 0; }
    else { agg.sellShares += t.shares || 0; agg.sellAmount += t.amount || 0; }
    map.set(t.symbol, agg);
  }
  return map;
};
// 每日盈亏记录：tables.daily 按「北京时间日期」存一份收盘账户快照。
// 自动记录（captureDailyPnlAuto）：交易日 15:00 后由定时器触发，当日已有记录则跳过（不覆盖手动记录）。
// 手动记录（portfolio.daypnlRecord）：一键记录/覆盖当日记录，用于自动记录缺失或盘中修正。
// 某日盘中当日盈亏的最高/最低采样：用于每日盈亏记录里的日内最高/最低（含记录时点的当前值）。
function dailyPnlExtremes(tables, date, current = null) {
  const pts = [];
  for (const [, p] of (tables?.intraday?.entries?.() || [])) {
    if (!p || p.date !== date || typeof p.totalDayPnl !== 'number' || !Number.isFinite(p.totalDayPnl)) continue;
    pts.push({ totalDayPnl: p.totalDayPnl, t: p.t || '' });
  }
  if (current && typeof current.totalDayPnl === 'number' && Number.isFinite(current.totalDayPnl)) {
    pts.push({ totalDayPnl: current.totalDayPnl, t: current.t || '' });
  }
  if (!pts.length) return {};
  let max = pts[0];
  let min = pts[0];
  for (const p of pts.slice(1)) {
    if (p.totalDayPnl > max.totalDayPnl) max = p;
    if (p.totalDayPnl < min.totalDayPnl) min = p;
  }
  return {
    maxDayPnl: max.totalDayPnl,
    maxDayPnlAt: max.t || null,
    minDayPnl: min.totalDayPnl,
    minDayPnlAt: min.t || null,
  };
}

export async function recordDailyPnl(tables, source = 'manual') {
  if (!tables?.daily) throw new Error('daily 表未初始化');
  const date = bjDay(new Date().toISOString());
  const list = await runOp('portfolio.list', {}, tables);
  if (list.quotesOk === false) throw new Error('行情取数失败，本次未记录当日盈亏（收盘自动记录下一分钟会重试，也可稍后手动记录）');
  // 账本读空防护（同 captureIntradayPnl）：持仓空 + 现金=初始 + 无盈亏 ⇒ 存储未就绪，抛错让收盘定时器下一分钟重试
  if ((list.items || []).every((r) => !(r.shares > 0)) && list.cash != null && list.initialCash != null && list.cash === list.initialCash && !list.totalDayPnl) {
    throw new Error('账本读空（存储未就绪），本次未记录当日盈亏（收盘自动记录下一分钟会重试，也可稍后手动记录）');
  }
  const nowIso = new Date().toISOString();
  const extremes = dailyPnlExtremes(tables, date, { totalDayPnl: list.totalDayPnl, t: bjHm(nowIso) });
  const rec = {
    date,
    ...extremes,
    cash: list.cash ?? null,
    totalValue: list.totalValue ?? null,
    totalAssets: list.totalAssets ?? null,
    totalPnl: list.totalPnl ?? null,
    totalDayPnl: list.totalDayPnl ?? null,
    totalBaseDayPnl: list.totalBaseDayPnl ?? null,
    totalOpDayPnl: list.totalOpDayPnl ?? null,
    positions: (list.items || []).filter((r) => (r.shares || 0) > 0).length,
    recordedAt: nowIso,
    source, // 'auto' 收盘自动 | 'manual' 手动记录
  };
  tables.daily.put(date, rec);
  return rec;
}
// 定时器入口：已有当日记录（自动或手动）→ exists 跳过；非交易日 → not-trading-day；其余记录并返回快照
export async function captureDailyPnlAuto(tables) {
  const date = bjDay(new Date().toISOString());
  if (tables?.daily?.get?.(date)) return { ok: false, reason: 'exists' };
  const dates = await getTradeDates();
  if (!Array.isArray(dates) || !dates.includes(date)) return { ok: false, reason: 'not-trading-day' };
  const record = await recordDailyPnl(tables, 'auto');
  return { ok: true, record };
}

// 盘中每分钟盈亏采样：9:25–15:00（北京时间）每分钟由定时器触发，写 tables.intraday。
// key = `${date}:${hhmm}`，值 = { date, t: 'hh:mm', minutes, cash, totalValue, totalAssets, totalPnl, totalDayPnl, positions, stocks, ts }。
// stocks 为逐持仓当日盈亏明细 [{ symbol, name, dayPnl, closed? }]，口径与 portfolio.list 的 items 一致
// （含当日清仓墓碑行，closed=true；其 dayPnl 仍计入 totalDayPnl）。
// 15:00 收盘自动记录（captureDailyPnlAuto）写入 daily 表后，同一日期的采样点保持不动——
// 趋势图始终读 intraday，日终记录读 daily，两者按 date 关联、互不干扰。
export async function captureIntradayPnl(tables) {
  if (!tables?.intraday) throw new Error('intraday 表未初始化');
  const now = new Date();
  const date = bjDay(now.toISOString());
  if (!date) return { ok: false, reason: 'bad-date' };
  // 北京时间分钟数：0:00 起算，统一向下取整确保 t 与 minutes 严格一致（避免 11:30:35 被 round 成 691 落入午休区间）
  const bjMin = ((now.getTime() + 8 * 3600_000) % 86_400_000) / 60_000; // 0..1439.x
  const minuteInt = Math.floor(bjMin); // 0..1439
  const hm = `${String(Math.floor(minuteInt / 60)).padStart(2, '0')}:${String(minuteInt % 60).padStart(2, '0')}`;
  // 交易时段（闭区间）：上午 9:25–11:30（565..690）、下午 13:00–15:00（780..900）；午休 11:31–12:59 及盘外不采样
  if (minuteInt < 565 || minuteInt > 900) return { ok: false, reason: 'outside-window' };
  if (minuteInt > 690 && minuteInt < 780) return { ok: false, reason: 'lunch-break' };
  if (new Date(now.getTime() + 8 * 3600_000).getUTCDay() % 6 === 0) return { ok: false, reason: 'weekend' };
  // 已有同一分钟采样点则跳过（定时器 60s 间隔，幂等）
  const key = `${date}:${hm}`;
  if (tables.intraday.get(key)) return { ok: false, reason: 'exists' };
  const list = await runOp('portfolio.list', {}, tables);
  if (list.quotesOk === false) return { ok: false, reason: 'quotes-unavailable' }; // 行情取数失败：跳过该分钟，不落盘假 0（图表跨过缺口）
  // 账本读空防护：持仓与现金同时呈「空 + 初始资金」说明存储尚未就绪（进程重启后的首个采样
  // 曾读到空库，落出 totalDayPnl=0、cash=初始资金的假点，如 2026-12-02 09:47/10:18）。
  // 真实平仓状态 cash≠初始 或 totalDayPnl=已实现盈亏，不会同时命中；账户刚 reset 的平仓线本身无信息量，跳过无害。
  // held 按 shares>0 计（当日清仓墓碑行 shares=0 不算持仓）。
  const heldN = (list.items || []).filter((r) => (r.shares || 0) > 0).length;
  if (heldN === 0 && list.cash != null && list.initialCash != null && list.cash === list.initialCash && !list.totalDayPnl) {
    return { ok: false, reason: 'store-not-ready' };
  }
  const point = {
    date,
    t: hm,
    minutes: minuteInt,
    cash: list.cash ?? null,
    totalValue: list.totalValue ?? null,
    totalAssets: list.totalAssets ?? null,
    totalPnl: list.totalPnl ?? null,
    totalDayPnl: list.totalDayPnl ?? null,
    totalBaseDayPnl: list.totalBaseDayPnl ?? null,
    totalOpDayPnl: list.totalOpDayPnl ?? null,
    positions: heldN,
    stocks: (list.items || [])
      .filter((r) => r && r.symbol && r.dayPnl != null)
      .map((r) => ({
        symbol: r.symbol,
        name: r.name ?? r.symbol,
        dayPnl: r.dayPnl,
        ...((r.shares || 0) <= 0 ? { closed: true } : {}),
      })),
    ts: now.toISOString(),
  };
  tables.intraday.put(key, point);
  return { ok: true, point };
}


export async function runOp(op, args = {}, tables) {
  if (tables && tables.kbars) kbarsTable = tables.kbars;
  switch (op) {
    case 'version': {
      // 版本号与仓库/文档地址：面板「关于」、Agent 自检、外部脚本核对用
      return versionInfo();
    }

    case 'suggest': {
      // 名称/拼音/代码模糊搜索 A股（添加自选时用）
      const q = String(args.q ?? args.keyword ?? '').trim();
      if (!q) throw new Error('请提供搜索关键词');
      return { items: await suggestStocks(q, { count: Math.min(10, Math.max(1, num(args.count) || 8)) }) };
    }

    case 'quote': {
      const syms = normalizeSymbols(args.symbols || []);
      if (syms.length === 0) throw new Error('未提供有效的 A股代码');
      const { quotes, source } = await getQuotes(syms);
      return { quotes, source, fetchedAt: new Date().toISOString() };
    }

    case 'kline': {
      const n = normalizeSymbols([args.symbol])[0];
      if (!n) throw new Error(`无效的 A股代码：${args.symbol}`);
      const period = args.period || 'day';
      const limit = args.limit || 60;
      const { bars } = await getKline(n, { period, limit });
      return { symbol: n.code, period, bars };
    }

    case 'analysis': {
      const n = normalizeSymbols([args.symbol])[0];
      if (!n) throw new Error(`无效的 A股代码：${args.symbol}`);
      const [quoteResult, klineResult] = await Promise.all([
        getQuotes([n]),
        getKline(n, { period: 'day', limit: 120 }),
      ]);
      const quote = quoteResult.quotes[0];
      const bars = klineResult.bars;
      if (!bars.length) throw new Error('无法获取 K线数据');
      const closes = bars.map((b) => b.close);
      const highs = bars.map((b) => b.high);
      const lows = bars.map((b) => b.low);
      const { dif, dea, hist } = macd(closes);
      const rsi14 = last(rsi(closes, 14));
      const { k, d, j } = kdj(highs, lows, closes, 9);
      const macdDif = last(dif);
      const macdDea = last(dea);
      const macdHist = last(hist);
      const kLast = last(k);
      const dLast = last(d);
      const jLast = last(j);
      const latest = closes[closes.length - 1];
      return {
        symbol: n.code,
        quote: quote ?? null,
        indicators: {
          ma5: last(ma(closes, 5)), ma10: last(ma(closes, 10)),
          ma20: last(ma(closes, 20)), ma60: last(ma(closes, 60)),
          dif: macdDif, dea: macdDea, hist: macdHist,
          macdSignal: macdDif != null && macdDea != null ? (macdHist > 0 ? '多头' : '空头') : '-',
          rsi14,
          rsiSignal: rsi14 != null ? (rsi14 > 70 ? '超买' : rsi14 < 30 ? '超卖' : '中性') : '-',
          k: kLast, d: dLast, j: jLast,
          kdjSignal: jLast != null ? (jLast > 100 ? '超买' : jLast < 0 ? '超卖' : '-') : '-',
          close: latest,
        },
        bars: bars.slice(-250),
        barCount: bars.length,
        at: new Date().toISOString(),
      };
    }

    case 'screen': {
      const sort = args.sort || 'amount';
      const limit = Math.min(300, Math.max(1, num(args.limit) || 30));
      const rows = await getMarketTop({ sort, asc: 0, limit: Math.max(300, limit * 10) });
      const f = (r) => {
        if (args.peMin != null && (r.pe == null || r.pe < num(args.peMin))) return false;
        if (args.peMax != null && (r.pe == null || r.pe > num(args.peMax))) return false;
        if (args.mcapMinYi != null && (r.totalMcapYi == null || r.totalMcapYi < num(args.mcapMinYi))) return false;
        if (args.mcapMaxYi != null && (r.totalMcapYi == null || r.totalMcapYi > num(args.mcapMaxYi))) return false;
        if (args.pctMin != null && (r.pctChange == null || r.pctChange < num(args.pctMin))) return false;
        if (args.pctMax != null && (r.pctChange == null || r.pctChange > num(args.pctMax))) return false;
        if (args.turnoverMin != null && (r.turnover == null || r.turnover < num(args.turnoverMin))) return false;
        return true;
      };
      const matched = rows.filter(f).slice(0, limit);
      return { rows: matched, sortLabel: SORT_MAP[sort] || sort, count: matched.length };
    }

    case 'energy': {
      // 沪深京三市日成交额（亿）+ 主要指数涨跌幅，用于量能趋势判断
      return getMarketEnergy({ days: num(args.days) || 20 });
    }

    case 'energyIntraday': {
      // 近 5 个交易日分钟成交额：各交易日开盘起截至每一分钟的累计成交额（亿）+ 最新交易日与历史同期对比
      return getMarketEnergyIntraday();
    }

    case 'powerful': {
      // 强势股：按交易日展示全市场当日涨幅>7%的股票（最近10个交易日）
      return getPowerful({ date: args.date ? String(args.date) : undefined }, tables);
    }

    case 'limitup': {
      // 涨停板：按交易日展示全市场涨停股票，并按连板数分组（首板/二板/三板…）
      return getLimitUp({ date: args.date ? String(args.date) : undefined }, tables);
    }

    case 'auction': {
      // 盘前竞价：三态（实时竞价 / 9:25 定格快照 / 开盘价重建），支持最近 10 个交易日切换
      return getAuction({ date: args.date ? String(args.date) : undefined, force: !!args.force }, tables);
    }

    case 'weibo': {
      // 微博监控（Weibo Crawler 本地服务）
      return getWeibos({
        page: num(args.page) || 1,
        pageSize: num(args.pageSize) || 30,
        userId: args.userId ? String(args.userId) : undefined,
        keyword: args.keyword ? String(args.keyword) : undefined,
        days: num(args.days) || undefined,
      }, tables);   // 传入 tables 以附带「已提取」标记
    }

    case 'sync.config.get':
      return syncConfigGet(tables);

    case 'sync.config.set':
      return syncConfigSet(tables, args);

    case 'sync.test':
      return syncTest(tables, args);

    case 'sync.push':
      return syncPush(tables, args);

    case 'sync.pull':
      return syncPull(tables, args);

    case 'sync.rollback':
      return syncRollback(tables);

    case 'watchlist.list': {
      const codes = [...tables.watchlist.keys()];
      const quotes = await getQuotes(normalizeSymbols(codes)).catch(() => ({ quotes: [] }));
      const qmap = new Map(quotes.quotes.map((q) => [q.code, q]));
      let items = codes.map((code) => {
        const rec = tables.watchlist.get(code) ?? {};
        const q = qmap.get(code);
        return compact({
          symbol: code,
          name: rec.name ?? q?.name ?? code,
          price: q?.price ?? null,
          pctChange: q?.pctChange ?? null,
          tier: normalizeTier(rec.tier),
          domain: normalizeDomain(rec.domain),
          tags: normalizeTags(rec.tags),
          note: rec.note,
          addedAt: rec.addedAt,
        });
      });
      // T-n 涨跌幅：最新价 vs T-(n+1) 收盘（K线基准带缓存，小并发拉取）。
      // 新浪日K盘中不含今日 bar（最后一根是 T-1）：用行情时间戳与 bar 日期比对判定，
      // 未含最新交易日时基准索引后移一根，保证 T-1 恒为 (现价−T-2收盘)/T-2收盘（近 2 日累计）。
      if (items.length) {
        const barsList = await mapLimited(items, 5, (it) => closeBars(it.symbol));
        items = items.map((it, i) => {
          const bars = barsList[i] || [];
          const qd = quoteDateOf(qmap.get(it.symbol)?.time);
          const lastDate = bars.length ? String(bars[bars.length - 1].date || '').slice(0, 10) : '';
          const lastIsT = !qd || !lastDate || lastDate === qd;
          const pctN = {};
          for (const n of PCT_N) pctN[n] = pctNOf(it.price, bars, n, lastIsT);
          return { ...it, pctN };
        });
      }
      if (args.tier) items = items.filter((i) => i.tier === normalizeTier(args.tier));
      if (args.domain) {
        const d = String(args.domain).trim();
        items = d === 'none' ? items.filter((i) => !i.domain) : items.filter((i) => i.domain === normalizeDomain(d));
      }
      // 标签云（当前关注度筛选范围内）
      const tagCount = new Map();
      for (const i of items) for (const t of i.tags) tagCount.set(t, (tagCount.get(t) || 0) + 1);
      const tagCloud = [...tagCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([tag, count]) => ({ tag, count }));
      if (args.tag) items = items.filter((i) => i.tags.includes(String(args.tag).trim()));
      const counts = { basic: 0, selected: 0, trading: 0 };
      for (const i of items) counts[i.tier] += 1;
      return { items, tiers: TIERS, counts, tagCloud };
    }

    case 'watchlist.add': {
      const syms = normalizeSymbols(args.symbols || []);
      if (!syms.length) throw new Error('请提供有效的 A股代码');
      const tier = normalizeTier(args.tier);
      const tags = normalizeTags(args.tags);
      const names = await namesFor(syms.map((s) => s.code));
      const added = [];
      const existed = [];
      for (const s of syms) {
        const cur = tables.watchlist.get(s.code);
        const name = names.get(s.code) ?? cur?.name ?? s.code;
        if (cur) {
          // 已存在：保留原关注度与标签，仅用更准的名称刷新（若此前名称缺失）
          if (!cur.name || cur.name === cur.symbol) tables.watchlist.put(s.code, { ...cur, name });
          existed.push(compact({ symbol: s.code, name, tier: normalizeTier(cur.tier), domain: normalizeDomain(cur.domain), tags: normalizeTags(cur.tags) }));
        } else {
          const domain = normalizeDomain(args.domain);
          tables.watchlist.put(s.code, { symbol: s.code, name, tier, domain, tags, addedAt: new Date().toISOString() });
          added.push(compact({ symbol: s.code, name, tier, domain, tags }));
        }
      }
      return { items: await enrichWithQuotes([...added, ...existed]), added, existed };
    }

    case 'watchlist.setTags': {
      const list = args.symbols ?? (args.symbol ? [args.symbol] : []);
      const syms = normalizeSymbols(list);
      if (!syms.length) throw new Error('请提供有效的 A股代码');
      const tags = normalizeTags(args.tags);
      const items = [];
      for (const s of syms) {
        const cur = tables.watchlist.get(s.code);
        if (!cur) throw new Error(`${s.code} 不在自选中`);
        const next = { ...cur, tags };
        tables.watchlist.put(s.code, next);
        items.push(compact(next));
      }
      return { items: await enrichWithQuotes(items) };
    }

    case 'watchlist.setTier': {
      const list = args.symbols ?? (args.symbol ? [args.symbol] : []);
      const syms = normalizeSymbols(list);
      if (!syms.length) throw new Error('请提供有效的 A股代码');
      const tier = args.tier;
      if (!tier || !Object.prototype.hasOwnProperty.call(TIERS, tier)) {
        throw new Error(`无效的关注度：${tier}（可选 basic/selected/trading）`);
      }
      const items = [];
      for (const s of syms) {
        const cur = tables.watchlist.get(s.code);
        if (!cur) throw new Error(`${s.code} 不在自选中`);
        const next = { ...cur, tier };
        tables.watchlist.put(s.code, next);
        items.push(compact(next));
      }
      return { items: await enrichWithQuotes(items) };
    }

    case 'watchlist.setDomain': {
      const list = args.symbols ?? (args.symbol ? [args.symbol] : []);
      const syms = normalizeSymbols(list);
      if (!syms.length) throw new Error('请提供有效的 A股代码');
      const domain = normalizeDomain(args.domain);
      if (args.domain && !domain) {
        throw new Error(`无效的领域分类：${args.domain}（可选 finance/consumer/cyclical/tech，或空清除）`);
      }
      const items = [];
      for (const s of syms) {
        const cur = tables.watchlist.get(s.code);
        if (!cur) throw new Error(`${s.code} 不在自选中`);
        const next = { ...cur, domain };
        tables.watchlist.put(s.code, next);
        items.push(compact(next));
      }
      return { items: await enrichWithQuotes(items) };
    }

    case 'watchlist.remove': {
      const syms = normalizeSymbols(args.symbols || []);
      for (const s of syms) await tables.watchlist.delete(s.code);
      return { items: [] };
    }

    case 'portfolio.list': {
      // 当日清仓的持仓保留「墓碑行」（shares=0 + closedAt）继续展示当日盈亏与总盈亏（周期已实现），
      // 持股数与市值置空，直到下一个交易日才不再显示：显示条件 = closedAt 的北京日期等于今天 或 等于交易日历的最新交易日
      // （周末/节假日仍可见最近一次清仓，新交易日开盘后消失；日历不可用时退回仅自然日比较）。
      let tradeDates = null;
      try { tradeDates = await getTradeDates(); } catch { /* 日历不可用：退回自然日判断 */ }
      const todayStr = bjDay(new Date().toISOString());
      const lastTradeDate = Array.isArray(tradeDates) ? tradeDates[tradeDates.length - 1] : null;
      const codes = [...tables.positions.keys()].filter((c) => {
        const rec = tables.positions.get(c);
        if (!rec || rec.shares) return true; // 正常持仓一律显示（含 rec 缺失的脏数据）
        if (!rec.closedAt) return false;     // shares=0 且无 closedAt 的历史残留：隐藏
        const closedDay = bjDay(rec.closedAt);
        return closedDay === todayStr || (lastTradeDate != null && closedDay === lastTradeDate);
      });
      const quotes = await getQuotes(normalizeSymbols(codes)).catch(() => ({ quotes: [] }));
      // 行情取数失败（网络抖动/接口限流）时上面的 catch 返回空行情：此时逐持仓 dayPnl 全为 null、
      // totalDayPnl 保持初始值 0——直接落盘会把「取数失败」伪装成「当日盈亏 0」。
      // 用 quotesOk 标记行情可用性，供盘中采样/收盘记录识别失败并跳过，避免写入假数据。
      const quotesOk = codes.length === 0 || quotes.quotes.length > 0;
      const qmap = new Map(quotes.quotes.map((q) => [q.code, q]));
      const todayAgg = todayTradesOf(tables);
      // 累计已实现盈亏（真实落袋）：从全部成交流水按时间正序重算每个持仓周期，
      // **只在该周期真正清仓时一次性结算**：周期已实现 = Σ卖出回款 − Σ买入金额。
      // 【为什么不能逐笔结算】摊薄成本口径下，卖出后成本价会被推高（(buySum−sellSum)/shares），
      //   已把本笔卖出盈亏吸收进剩余持仓成本。若再逐笔兑现 (卖出−卖出时成本)×股数，
      //   同一笔亏损会被「成本抬升」和「逐笔结算」各算一次（688820 因此重复计入 3202.33，
      //   显示 −1748.33 而清仓真实兑现应为 +1454）。故卖出只更新成本路径，不累加 realized。
      // 无歧义的净盈亏口径：netPnl = totalAssets − initialTotal（严格恒等），见下方返回值。
      const realizedPnl = (() => {
        if (!tables.trades) return { total: 0, closedRealized: new Map(), closedBuy: new Map(), cycles: [] };
        const st = new Map(); // code → { shares, buySum, sellSum, openedAt }
        const closedRealized = new Map(); // 已清仓标的 → 最近一个持仓周期的已实现盈亏（Σ卖−Σ买，供墓碑行展示总盈亏）
        const closedBuy = new Map();      // 已清仓标的 → 该周期的累计买入金额（作盈亏百分比分母）
        const cycles = [];                // 全部已了结持仓周期（含历史）：每次清仓归档一条，供「已了结持仓」列表展示
        let realized = 0;
        const all = [...tables.trades.entries()].map(([, v]) => v).filter((t) => t && t.symbol)
          .sort((a, b) => (a.time < b.time ? -1 : 1));
        for (const t of all) {
          const cur = st.get(t.symbol) || { shares: 0, buySum: 0, sellSum: 0 };
          if (t.side === 'buy') {
            if (!cur.shares) cur.openedAt = t.time; // 从零买入 → 新持仓周期起点
            cur.shares += t.shares || 0;
            cur.buySum += t.amount || 0;
          } else {
            const sh = t.shares || 0;
            // 卖出只推进成本路径（摊薄成本 = (buySum−sellSum)/shares，卖出后自然被推高），
            // 不在此处结算盈亏 —— 周期盈亏留到 shares 归零时一次性算。
            cur.sellSum += t.amount || 0;
            cur.shares -= sh;
            if (cur.shares <= 1e-9) { // 清仓重置，再买重新起算；归档该持仓周期（供墓碑行与已了结持仓列表）
              const cycleRealized = cur.sellSum - cur.buySum; // 周期整体兑现：整个周期的卖出回款 − 买入金额
              realized += cycleRealized;
              const cycle = {
                symbol: t.symbol, name: t.name || t.symbol,
                openedAt: cur.openedAt || null, closedAt: t.time,
                heldDays: cur.openedAt ? Math.max(1, Math.round((Date.parse(t.time) - Date.parse(cur.openedAt)) / 86400_000)) : null,
                buySum: +cur.buySum.toFixed(2), sellSum: +cur.sellSum.toFixed(2), realized: +cycleRealized.toFixed(2),
              };
              cycles.push(cycle);
              closedRealized.set(t.symbol, cycle.realized);
              closedBuy.set(t.symbol, cycle.buySum);
              cur.shares = 0; cur.buySum = 0; cur.sellSum = 0; cur.openedAt = undefined;
            }
          }
          st.set(t.symbol, cur);
        }
        return { total: +realized.toFixed(2), closedRealized, closedBuy, cycles };
      })();
      // 已兑现（realizedPnl）= 初始资金 − 总资产（派生值），在下方账户汇总处计算；
      //   流水重放值 realizedReplay 仅作对账参考与「已了结持仓」列表使用，不参与已兑现计算。
      const realizedReplay = realizedPnl.total;
      const { closedRealized, closedBuy } = realizedPnl;
      const items = [];
      let totalPnl = 0;
      let openPnlAnchor = 0; // 锚成本逐行口径（仅对账参考，展示用 openPnl=倒挤恒等口径）
      let totalValue = 0;
      let totalDayPnl = 0;
      let totalBaseDayPnl = 0; // 昨日持仓基准当日盈亏合计（今日若不操作时的当日盈亏）
      let valueComplete = true; // totalValue 是否覆盖全部持仓（个别股票缺价时为 false，账户口径当日盈亏退回逐持仓求和）
      for (const code of codes) {
        const rec = tables.positions.get(code);
        const q = qmap.get(code);
        const price = q?.price ?? null;
        const isClosedRow = !!(rec && !rec.shares && rec.closedAt); // 当日清仓墓碑行：保留当日盈亏与总盈亏，置空持股数与市值
        const marketValue = price != null && rec ? +(price * rec.shares).toFixed(2) : null;
        // 墓碑行的总盈亏 = 该持仓周期的累计已实现盈亏（摊薄口径重放 closedRealized；无流水时退回清仓时写入的 closedPnl）
        const closedPnl = isClosedRow ? (closedRealized.get(code) ?? rec.closedPnl ?? null) : null;
        const closedCost = isClosedRow ? (closedBuy.get(code) ?? (rec.closedPnl != null && rec.closedShares && rec.costPrice ? +(rec.costPrice * rec.closedShares).toFixed(2) : null)) : null;
        const pnl = isClosedRow ? closedPnl : (price != null && rec ? +((price - rec.costPrice) * rec.shares).toFixed(2) : null);
        const pnlPct = isClosedRow
          ? (closedPnl != null && closedCost ? +((closedPnl / closedCost) * 100).toFixed(2) : null)
          : (rec?.costPrice ? +(((price - rec.costPrice) / rec.costPrice) * 100).toFixed(2) : null);
        // 当日盈亏：按成交订单分段计算，不能把今日买入的持仓也按昨收基准：
        //   昨日持仓（现价−昨收）+ 今日买入仍持有（现价−买入均价）+ 今日卖出已实现（卖出均价−昨收）。
        // 今日卖出优先来自昨日持仓（A股 T+1）；模拟仓若卖出今日买入的部分，该段按（卖出均价−买入均价）实现。
        const change = q?.change ?? (price != null && q?.prevClose != null ? +(price - q.prevClose).toFixed(4) : null);
        const prevClose = q?.prevClose ?? (price != null && change != null ? +(price - change).toFixed(4) : null);
        const agg = todayAgg.get(code);
        const boughtToday = agg?.buyShares || 0;
        const soldToday = agg?.sellShares || 0;
        const avgBuy = boughtToday ? (agg.buyAmount || 0) / boughtToday : null;
        const avgSell = soldToday ? (agg.sellAmount || 0) / soldToday : null;
        let dayPnl = null;
        let baseDayPnl = null;
        let opDayPnl = null;
        if (rec && price != null && prevClose != null) {
          const overnight0 = rec.shares + soldToday - boughtToday; // 日初持股
          const soldFromOvernight = Math.min(soldToday, Math.max(overnight0, 0));
          const soldFromToday = soldToday - soldFromOvernight;
          dayPnl = change * (overnight0 - soldFromOvernight)
            + (avgBuy != null ? (price - avgBuy) * (boughtToday - soldFromToday) : 0)
            + (avgSell != null ? (avgSell - prevClose) * soldFromOvernight : 0)
            + (avgSell != null && avgBuy != null ? (avgSell - avgBuy) * soldFromToday : 0);
          dayPnl = +dayPnl.toFixed(2);
          // 昨日持仓基准当日盈亏（不操作当日盈亏）= (现价 − 昨收) × 日初持股；
          // 今日操作盈亏增量 = 实际当日盈亏 − 昨仓基准盈亏 = 今日买入×(现价−买入均价) + 今日卖出×(卖出均价−现价)。
          baseDayPnl = +(change * overnight0).toFixed(2);
          opDayPnl = +(dayPnl - baseDayPnl).toFixed(2);
        }
        // 昨日持股（日初持股 = 当前股数 + 今日卖出 − 今日买入），列表「持股」列按「最新/昨日」展示；无成交时与 shares 相同
        const prevShares = rec ? Math.max(rec.shares + soldToday - boughtToday, 0) : null;
        if (pnl != null) totalPnl += pnl; // 墓碑行计入其周期已实现盈亏：价格齐全时 totalPnl = 净盈亏（见下方恒等式注释）
        if (pnl != null && (rec?.shares || 0) > 0) openPnlAnchor += pnl; // 仅在持行锚成本口径（墓碑行 shares=0 自然排除）；展示用倒挤 openPnl
        if (marketValue != null) totalValue += marketValue;
        else if (!isClosedRow) valueComplete = false; // 墓碑行市值恒为 0，缺价不算行情不完整
        if (dayPnl != null) totalDayPnl += dayPnl;
        if (baseDayPnl != null) totalBaseDayPnl += baseDayPnl;
        items.push({ symbol: code, name: rec?.name ?? q?.name ?? code, shares: rec?.shares, prevShares, costPrice: rec?.costPrice, price, pctChange: q?.pctChange ?? null, marketValue: isClosedRow ? null : marketValue, pnl, pnlPct, dayPnl, baseDayPnl, opDayPnl,
          ...(boughtToday || soldToday ? { dayBought: boughtToday, daySold: soldToday, dayAvgBuy: avgBuy != null ? +avgBuy.toFixed(4) : null, dayAvgSell: avgSell != null ? +avgSell.toFixed(4) : null } : {}), ...(isClosedRow ? { closedAt: rec.closedAt } : {}) });
      }
      // 现金账户首次访问时初始化：171 万 + 既有持仓按成本价折算的初始投入（迁移现有建仓）。
      // 放在 list 里而非首次交易里，确保打开模拟仓即可看到现金与总资产。
      const cashAcct = cashOf(tables);
      // 账户六项数据（用户定义口径）：
      //   现金 cash、初始资金 initial —— 录入值，可直接修正（portfolio.setCash / portfolio.setInitial）；
      //   持仓市值 totalValue = Σ现价×股数；总资产 totalAssets = 现金 + 持仓市值 —— 计算值，不可直接修正；
      //   持仓浮盈 openPnl = Σ仅在持行(现价 − 成本价)×股数 —— 锚成本口径，实时价驱动；
      //   已兑现 realizedPnl = 总资产 − 持仓浮盈 − 初始资金 = 累计盈亏 − 持仓浮盈（已实现部分，正数=盈利）—— 派生值，不可直接修正；
      //   （持仓浮盈为负数时取相反数计入，等价于「总资产 + 持仓浮盈的相反数 − 初始资金」）
      //   累计盈亏 netPnl = 总资产 − 初始资金 = 已兑现 + 持仓浮盈（严格恒等）。
      //   totalPnl 保留为 Σ全部行 pnl（含墓碑行），仅作旧字段兼容。
      //   floatAdj / openPnlAnchor 与 openPnl 同值（历史字段名，保留兼容）。
      //   【行情失败】quotesOk=false 或 valueComplete=false 时 totalValue 覆盖不全 →
      //     totalValue/totalAssets/openPnl/totalDayPnl/已兑现/累计盈亏 全置 null，
      //     绝不给缺价持仓按市值 0 算而显示误导性巨额亏损；展示层据此显示「行情不可用」。
      const quotesReliable = quotesOk && valueComplete;
      const totalValueOut = quotesReliable ? +totalValue.toFixed(2) : null;
      const totalAssetsOut = quotesReliable && cashAcct ? +(cashAcct.cash + totalValue).toFixed(2) : null;
      const initialCash = cashAcct?.initial ?? null;
      const netPnl = quotesReliable && totalAssetsOut != null && initialCash != null
        ? +(totalAssetsOut - initialCash).toFixed(2) : null;              // 累计盈亏 = 总资产 − 初始资金
      const openPnl = quotesReliable ? +openPnlAnchor.toFixed(2) : null;   // 持仓浮盈：锚成本口径，实时价驱动
      const realizedTotal = netPnl != null && openPnl != null
        ? +(netPnl - openPnl).toFixed(2) : null;                          // 已兑现 = 总资产 − 持仓浮盈 − 初始资金（= 累计盈亏 − 持仓浮盈）
      const floatAdj = openPnl;                  // 旧别名兼容
      const pnlFromAssets = netPnl;              // 存量口径已并入主口径
      const assetsGap = netPnl != null ? 0 : null;
      const lossTotal = realizedTotal != null ? +(-realizedTotal).toFixed(2) : null; // 兼容旧字段：累计亏损额（= −已兑现）
      const realizedAdjustment = null;           // 已兑现为派生值，不再支持手动修正
      // 当日盈亏（逐持仓口径，唯一口径）：完全由「持仓股数 + 当日买卖成交记录 + 昨收价/实时价」计算，
      //   与现金、总资产、每日收盘快照**无关** —— 手工修正现金（portfolio.setCash）或 setInitial
      //   都不会改变当日盈亏（此前用「总资产 − 上日收盘总资产」的账户口径会被现金修正污染，已废弃）。
      // 逐持仓分段（见上方循环）：
      //   昨日持仓仍持有 (现价−昨收)×股数 + 今日买入仍持有 (现价−买入均价)×股数
      //   + 今日卖出昨仓 (卖出均价−昨收)×股数 + 今日卖出今买 (卖出均价−买入均价)×股数。
      // Σ 覆盖全部行，含今日清仓的墓碑行（shares=0 时 overnight0 = soldToday，
      //   该项退化为 (卖出均价−昨收)×昨仓卖出股数），因此清仓/日内往返不丢已实现盈亏。
      // 行情缺价（quotesReliable=false）时置 null，不以缺价按 0 估值。
      const dayPnlTotal = quotesReliable ? +totalDayPnl.toFixed(2) : null;
      const baseDayPnlTotal = quotesReliable ? +totalBaseDayPnl.toFixed(2) : null;
      const opDayPnlTotal = dayPnlTotal != null && baseDayPnlTotal != null
        ? +(dayPnlTotal - baseDayPnlTotal).toFixed(2) : null;
      const dayPnlSettled = null; // 逐持仓口径下已了结盈亏已含在 Σ 内，不再单列差额（保留字段兼容）
      return { items, totalPnl: quotesReliable ? +totalPnl.toFixed(2) : null, openPnl, openPnlAnchor: openPnl, totalValue: totalValueOut, totalDayPnl: dayPnlTotal, totalBaseDayPnl: baseDayPnlTotal, totalOpDayPnl: opDayPnlTotal, dayPnlSettled, quotesOk, quotesReliable, realizedPnl: realizedTotal, realizedReplay, realizedAdjustment, netPnl, pnlFromAssets, assetsGap, lossTotal, floatAdj, cash: cashAcct?.cash ?? null, initialCash: cashAcct?.initial ?? null, totalAssets: totalAssetsOut, clearedHistory: realizedPnl.cycles.slice(-50).reverse(), includeCleared: args?.includeCleared === true };
    }

    case 'portfolio.add': {
      const n = normalizeSymbols([args.symbol])[0];
      if (!n) throw new Error('请提供有效的 A股代码');
      const shares = num(args.shares);
      const costPrice = num(args.costPrice);
      if (!shares || shares <= 0 || !costPrice || costPrice <= 0) throw new Error('请提供有效的持股数与成本价');
      const names = await namesFor([n.code]);
      await tables.positions.put(n.code, { symbol: n.code, name: names.get(n.code) ?? n.code, shares, costPrice, openedAt: new Date().toISOString() });
      return { items: [{ symbol: n.code, name: names.get(n.code) ?? n.code, shares, costPrice }] };
    }

    case 'portfolio.remove': {
      const n = normalizeSymbols([args.symbol])[0];
      if (!n) throw new Error('请提供有效的 A股代码');
      await tables.positions.delete(n.code);
      return { items: [] };
    }

    case 'portfolio.buy':
    case 'portfolio.sell': {
      const side = op === 'portfolio.buy' ? 'buy' : 'sell';
      const resolved = await resolveStockSymbol(args.symbol ?? args.name, tables, { preferHeld: side === 'sell' });
      if (resolved.ambiguous) throw ambiguousStockError(resolved);
      const n = resolved.norm;
      const shares = num(args.shares);
      if (!shares || shares <= 0) throw new Error('请提供有效的股数（正整数）');
      const rec = tables.positions.get(n.code);
      const names = await namesFor([n.code]);
      const name = names.get(n.code) ?? rec?.name ?? resolved.name ?? n.code;
      // 成交价：默认实时现价，可手动指定（限价模拟）
      let price = num(args.price);
      if (price == null || price <= 0) {
        const { quotes } = await getQuotes(normalizeSymbols([n.code])).catch(() => ({ quotes: [] }));
        price = quotes[0]?.price ?? null;
      }
      if (price == null || price <= 0) throw new Error(`获取不到 ${n.code} 的实时价格，请手动指定价格`);
      const amount = +(price * shares).toFixed(2);
      const acct = cashOf(tables);

      if (side === 'buy') {
        // 不做现金充足校验：允许买入后现金为负（模拟加仓场景）
        const cur = tables.positions.get(n.code);
        const fresh = !cur || !cur.shares; // 无持仓或清仓墓碑行（shares=0）→ 全新起算成本
        // 加权成本：(旧股数×旧成本 + 本次金额) / (旧股数+本次股数)
        const totalShares = (fresh ? 0 : cur.shares) + shares;
        const costPrice = fresh ? price : +(((cur.shares * cur.costPrice) + amount) / totalShares).toFixed(4);
        tables.positions.put(n.code, { symbol: n.code, name, shares: totalShares, costPrice, openedAt: fresh ? new Date().toISOString() : cur.openedAt });
        tables.cash.put(CASH_KEY, { ...acct, cash: +(acct.cash - amount).toFixed(2), updatedAt: new Date().toISOString() });
        pushTrade(tables, { symbol: n.code, name, side, price, shares, amount });
        return compact({ side, symbol: n.code, name, price, shares, amount, cash: +(acct.cash - amount).toFixed(2), negativeCash: acct.cash - amount < -1e-6, position: { shares: totalShares, costPrice } });
      }

      // sell：校验持仓
      if (!rec || !rec.shares) throw new Error(`未持有 ${n.code}，无法卖出`);
      if (shares > rec.shares) throw new Error(`卖出股数超过持仓：持有 ${rec.shares}，请求卖出 ${shares}`);
      const left = rec.shares - shares;
      let costAfter = rec.costPrice;
      // 该笔已实现盈亏（摊薄口径）：卖出金额 − 卖出股数×当前成本价。
      // 已兑现落盘维护：每笔卖出都按此增量累加，与是否清仓无关。
      const realizedDelta = +(amount - rec.costPrice * shares).toFixed(2);
      if (left > 0) {
        // 摊薄成本：卖出后 成本 =（原成本×原股数 − 卖出金额）/ 剩余股数（盈利摊低、亏损摊高），下限 0
        const diluted = (rec.costPrice * rec.shares - amount) / left;
        costAfter = Math.max(+diluted.toFixed(4), 0);
        tables.positions.put(n.code, { ...rec, name, shares: left, costPrice: costAfter });
      } else {
        // 当日清仓保留「墓碑行」（shares=0 + closedAt）：持仓列表继续显示该股，保留当日盈亏与
        // 总盈亏（周期累计已实现，portfolio.list 从落盘已兑现/流水重放读取；closedPnl/closedShares 为兜底），
        // 持股数与市值在列表中置空。下一交易日起由 portfolio.list 过滤隐藏；当日再买入会在 buy 分支复活为全新持仓。
        tables.positions.put(n.code, { ...rec, name, shares: 0, costPrice: rec.costPrice, closedShares: rec.shares, closedPnl: realizedDelta, closedAt: new Date().toISOString() });
      }
      tables.cash.put(CASH_KEY, { ...acct, cash: +(acct.cash + amount).toFixed(2), updatedAt: new Date().toISOString() });
      pushTrade(tables, { symbol: n.code, name, side, price, shares, amount, realizedDelta });
      return compact({ side, symbol: n.code, name, price, shares, amount, realizedDelta, cash: +(acct.cash + amount).toFixed(2), position: left > 0 ? { shares: left, costPrice: costAfter } : null });
    }

    case 'portfolio.sync': {
      // 智能对齐实盘：给定目标持仓快照（股数/成本价/可选已清仓盈亏），反算每只需补的买卖动作与成交价，
      // 走 portfolio.buy / portfolio.sell 补齐流水与现金；dryRun=true 只返回计划不落盘。
      // 反算依据（摊薄成本口径）：
      //   加仓 S0→S1：C1 = (S0*C0 + dS*P)/(S0+dS) → P = (S1*C1 − S0*C0)/dS
      //   减仓 S0→S1：C1 = (S0*C0 − dS*P)/(S0−dS) → P = (S0*C0 − S1*C1)/dS
      //   清仓 S1=0：截图成本价即买入价，配合 realizedPnl 可反推卖价 P = C1 + realizedPnl/S0
      const raw = Array.isArray(args.holdings) ? args.holdings : null;
      if (!raw) throw new Error('请提供 holdings 数组：[{symbol,shares,costPrice,realizedPnl?}, ...]，shares=0 表示已清仓');
      const dryRun = args.dryRun === true || args.dryRun === 'true';
      const plans = [];
      for (const h of raw) {
        const n = normalizeSymbols([h?.symbol ?? h?.code])[0];
        if (!n) throw new Error(`无效的持仓代码：${h?.symbol ?? h?.code}`);
        const targetShares = num(h.shares);
        const targetCost = num(h.costPrice);
        const realizedPnl = num(h.realizedPnl); // 已清仓行的累计盈亏（截图），用于反推卖价
        if (targetShares == null || targetShares < 0) throw new Error(`${n.code} 的 shares 无效`);
        if (targetShares > 0 && (targetCost == null || targetCost <= 0)) throw new Error(`${n.code} 的 costPrice 无效（目标持仓>0 时必须提供正数成本价）`);
        const cur = tables.positions.get(n.code);
        const haveShares = cur?.shares || 0;
        const haveCost = cur?.costPrice || 0; // 摊薄成本；清仓墓碑行保留原成本价供展示
        const dShares = targetShares - haveShares;
        if (Math.abs(dShares) < 0.001) {
          if (targetShares === 0) {
            plans.push({ symbol: n.code, name: h.name ?? cur?.name ?? n.code, action: 'unchanged', reason: 'both-empty', from: { shares: haveShares, costPrice: haveCost }, to: { shares: targetShares, costPrice: targetCost } });
          } else if (Math.abs(targetCost - haveCost) < 0.01 || Math.abs(targetCost - (cur?.costPrice ?? 0)) < 0.01) {
            plans.push({ symbol: n.code, name: h.name ?? cur?.name ?? n.code, action: 'unchanged', reason: 'already-matched', from: { shares: haveShares, costPrice: haveCost }, to: { shares: targetShares, costPrice: targetCost } });
          } else {
            throw new Error(`${n.code} 股数相同但成本差 ${(targetCost - haveCost).toFixed(3)}（${haveCost}→${targetCost}），无法用买卖流水反算，请用 setCost 调整`);
          }
          continue;
        }
        let action;
        let price;
        let shares;
        if (dShares > 0) {
          action = 'buy';
          shares = dShares;
          price = ((haveShares + dShares) * targetCost - haveShares * haveCost) / dShares;
        } else {
          action = 'sell';
          shares = -dShares;
          if (targetShares === 0 && realizedPnl != null) {
            // 清仓：截图成本价即买入价，卖价 = 买入价 + 已实现盈亏/股数
            price = targetCost + realizedPnl / haveShares;
          } else {
            price = (haveShares * haveCost - targetShares * targetCost) / shares;
          }
        }
        if (!Number.isFinite(price) || price <= 0) throw new Error(`${n.code} 反算成交价无效（${price}），请核对目标股数/成本与当前持仓的因果关系`);
        price = +price.toFixed(4);
        plans.push({
          symbol: n.code, name: h.name ?? cur?.name ?? n.code, action, shares, price,
          from: { shares: haveShares, costPrice: haveCost },
          to: { shares: targetShares, costPrice: targetCost, ...(targetShares === 0 && realizedPnl != null ? { realizedPnl } : {}) },
        });
      }
      if (dryRun) return { dryRun: true, plans };
      // 落盘：先执行卖出（含清仓），再执行买入；清仓后用 setCost 把墓碑行成本对齐截图买入价，
      // 并同步把买入流水价/金额改为截图成本，使流水重放口径与累计盈亏一致。
      const results = [];
      const sells = plans.filter((p) => p.action === 'sell');
      const buys = plans.filter((p) => p.action === 'buy');
      for (const p of [...sells, ...buys]) {
        const r = await runOp(p.action === 'buy' ? 'portfolio.buy' : 'portfolio.sell', { symbol: p.symbol, shares: p.shares, price: p.price }, tables);
        let costFixed = false;
        if (p.action === 'sell' && p.to.shares === 0 && p.to.costPrice > 0) {
          const tomb = tables.positions.get(p.symbol);
          if (tomb && !tomb.shares) {
            tables.positions.put(p.symbol, { ...tomb, costPrice: p.to.costPrice });
            for (const [id, t] of tables.trades.entries()) {
              if (t && t.symbol === p.symbol && t.side === 'buy') {
                tables.trades.put(id, { ...t, price: p.to.costPrice, amount: +(p.to.costPrice * t.shares).toFixed(2) });
              }
            }
            costFixed = true;
          }
        }
        results.push({ symbol: p.symbol, action: p.action, shares: p.shares, price: p.price, cash: r.cash, position: r.position, costFixed });
      }
      const after = await runOp('portfolio.list', {}, tables);
      return {
        dryRun: false, plans, results,
        summary: { cash: after.cash, totalAssets: after.totalAssets, totalDayPnl: after.totalDayPnl, dayPnlSettled: after.dayPnlSettled, items: after.items.map((i) => ({ symbol: i.symbol, shares: i.shares, costPrice: i.costPrice, pnl: i.pnl })) },
      };
    }

    case 'portfolio.setCost': {
      // 手动调整持仓成本价（记账修正，不影响现金与流水）：调整后 盈亏 =（现价 − 新成本价）× 股数 自动重算
      const resolved = await resolveStockSymbol(args.symbol ?? args.name, tables, { preferHeld: true });
      if (resolved.ambiguous) throw ambiguousStockError(resolved);
      const n = resolved.norm;
      const rec = tables.positions.get(n.code);
      if (!rec || !rec.shares) throw new Error(`未持有 ${n.code}，无法调整成本价`);
      const costPrice = num(args.costPrice);
      if (costPrice == null || costPrice <= 0) throw new Error('请提供有效的成本价（正数）');
      const prevCostPrice = rec.costPrice;
      tables.positions.put(n.code, { ...rec, costPrice: +costPrice.toFixed(4), costAdjustedAt: new Date().toISOString() });
      const names = await namesFor([n.code]);
      return { costAdjusted: true, symbol: n.code, name: names.get(n.code) ?? rec.name ?? resolved.name ?? n.code, shares: rec.shares, costPrice: +costPrice.toFixed(4), prevCostPrice };
    }

    case 'portfolio.setCash': {
      // 修正可用现金（录入值）。已兑现 = 总资产 − 持仓浮盈 − 初始资金 会自动随之变化。
      //   cash       现金目标值（≥ 0）
      //   adjustment 在当前现金基础上的增量（正/负）
      // 不改成交流水、不改持仓与成本价。
      const acct = stripLegacyRealized(cashOf(tables));
      const cash = num(args.cash);
      const adjustment = num(args.adjustment);
      if (cash == null && adjustment == null) throw new Error('请提供 cash（现金目标值）或 adjustment（增量）');
      if (cash != null && adjustment != null) throw new Error('cash 与 adjustment 只能二选一');
      const prevCash = +acct.cash;
      const next = cash != null ? +cash.toFixed(2) : +(prevCash + adjustment).toFixed(2);
      if (next < 0) throw new Error(`修正后现金为负（${next}）：当前 ${prevCash}，请检查目标值或增量`);
      // 修正差额记进「按日修正台账」cashAdjustByDay，**仅作审计留痕**：
      //   当日盈亏已改为逐持仓口径（持仓股数 + 当日买卖成交 + 昨收/实时价），
      //   与现金、总资产完全无关，因此现金修正不会影响当日盈亏，无需再扣除。
      //   历史收盘快照（daily）同样保持原样，不被改写。
      const cashDelta = +(next - prevCash).toFixed(2);
      const ledger = { ...(acct.cashAdjustByDay || {}) };
      if (cashDelta !== 0) {
        const dayKey = bjDay();
        const sum = +((ledger[dayKey] ?? 0) + cashDelta).toFixed(2);
        if (Math.abs(sum) < 0.005) delete ledger[dayKey]; else ledger[dayKey] = sum;
      }
      tables.cash.put(CASH_KEY, { ...acct, cash: next, cashAdjustByDay: ledger, cashAdjustedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      const after = await runOp('portfolio.list', {}, tables);
      return {
        cashAdjusted: true,
        prevCash,
        cash: next,
        initialCash: after.initialCash,
        totalValue: after.totalValue,
        totalAssets: after.totalAssets,
        realizedPnl: after.realizedPnl,
        openPnl: after.openPnl,
        netPnl: after.netPnl,
      };
    }

    case 'portfolio.setInitial': {
      // 修正初始资金（录入值，默认 1710000）。已兑现 = 总资产 − 持仓浮盈 − 初始资金 会自动随之变化。
      // 不改现金、不改成交流水、不改持仓与成本价。
      const acct = stripLegacyRealized(cashOf(tables));
      const initial = num(args.initial);
      if (initial == null || initial <= 0) throw new Error('请提供有效的初始资金（正数）');
      const prevInitial = +(acct.initial ?? INITIAL_CASH);
      tables.cash.put(CASH_KEY, { ...acct, initial: +initial.toFixed(2), initialAdjustedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      const after = await runOp('portfolio.list', {}, tables);
      return {
        initialAdjusted: true,
        prevInitial,
        initial,
        cash: after.cash,
        totalAssets: after.totalAssets,
        realizedPnl: after.realizedPnl,
        openPnl: after.openPnl,
        netPnl: after.netPnl,
      };
    }


    case 'portfolio.sentence': {
      // 一句话下单：解析「买入/卖出/清仓 + 名称或代码 [+ 股数][股][价格…元]」，转调 portfolio.buy/sell。
      // 解析用「占位符替换」而非字符串拼接：股数/价格段消费后替换成哨兵，边界天然干净；
      // 6 位代码（0/3/5/6/8 开头）优先整体提取，已提取代码时裸数字不再当股数（防「清仓300476」把代码当股数）。
      const text = String(args.text ?? '').trim();
      if (!text) throw new Error('请输入指令，如：买入胜宏科技500股价格145.11 / 卖出胜宏科技500股价格145.11 / 清仓胜宏科技');
      const m = text.match(/^(买入|卖出|清仓|买|卖)\s*(.+)$/);
      if (!m) throw new Error('无法识别操作动词：请以「买入 / 卖出 / 清仓」开头，如「买入胜宏科技500股价格145.11」');
      const side = m[1] === '买入' || m[1] === '买' ? 'buy' : 'sell';
      let rest = `\u0001${m[2]}\u0001`; // 两侧哨兵，保证边界匹配
      const closeAll = m[1] === '清仓';
      // 1) 6 位代码（A股/ETF 形态），保留在文本中供 nameSeg 使用
      let code = null;
      rest = rest.replace(/([03568]\d{5})(?![.\d])/, (mm, c) => { code = c; return mm; });
      // 2) 价格：「价格145.11」「@145.11」「145.11元」
      let price = null;
      rest = rest.replace(/(?:价格|均价|@)\s*(\d+(?:\.\d+)?)(?:元|块)?|(\d+(?:\.\d+)?)(?:元|块)\s*$/, (mm, p1, p2) => { price = parseFloat(p1 ?? p2); return '\u0001'; });
      // 3) 股数：「500股」「0.5手」(=50股)
      let shares = null;
      rest = rest.replace(/(\d+(?:\.\d+)?)\s*(?:手|股)/, (mm, v) => { shares = /手/.test(mm) ? Math.round(parseFloat(v) * 100) : parseInt(v, 10); return '\u0001'; });
      // 4) 裸数字兜底：「卖出胜宏科技500」；已有代码时不再消费（防「清仓300476」把代码当股数），无代码时 6 位 0/3/6 开头数字优先当代码
      if (shares == null && !code) {
        rest = rest.replace(/(?<!\d\.)([03568]\d{5})(?![.\d])/, (mm, c) => { code = c; return mm; });
        if (!code) rest = rest.replace(/(?<!\d\.)(\d{2,7})(?![.\d])/, (mm, v) => { shares = parseInt(v, 10); return '\u0001'; });
      }
      const nameSeg = rest.split('\u0001').join('').replace(/价格|现价|市价|实价|成本|全部|所有/g, '').replace(/\s+/g, '').trim();
      if (!nameSeg) throw new Error('未识别到股票名称或代码，如「买入胜宏科技500股价格145.11」');
      let name = null;
      if (!/^\d{6}$/.test(nameSeg)) {
        code = null;
        const normSeg = normStockName(nameSeg);
        for (const [c, r] of tables.positions.entries()) { if (r.name && normStockName(r.name) === normSeg) { code = c; name = r.name; break; } }
        if (!code) {
          for (const [c, r] of tables.watchlist.entries()) { if (r.name && normStockName(r.name) === normSeg) { code = c; name = r.name; break; } }
        }
        if (!code) {
          const hits = await suggestStocks(nameSeg, { count: 5 }).catch(() => []);
          const exact = hits.find((h) => normStockName(h.name) === normSeg);
          const pick = exact ?? hits[0];
          if (!pick) throw new Error(`搜索不到「${nameSeg}」，请确认名称或改用 6 位代码`);
          code = pick.code; name = pick.name;
          if (!exact && hits.length > 1) {
            // 非精确命中时提示候选，仍按最优先结果执行（结果里带 candidates 供核对）
            return { needConfirm: true, interpreted: { side, symbol: code, name: pick.name, shares, price }, candidates: hits.map((h) => ({ code: h.code, name: h.name })), note: `「${nameSeg}」非精确匹配，已按最相似结果 ${pick.code} ${pick.name} 执行前请确认；如需换标的请用代码重发。` };
          }
        }
      }
      const nn = normalizeSymbols([code])[0];
      if (!nn) throw new Error(`${code} 不是有效的 A股代码`);
      // 清仓 = 卖出全部持仓
      if (closeAll) {
        const rec = tables.positions.get(nn.code);
        if (!rec || !rec.shares) throw new Error(`未持有 ${nn.code}，无法清仓`);
        if (shares != null && shares !== rec.shares) throw new Error(`清仓股数应为全部持仓 ${rec.shares} 股，请求为 ${shares}`);
        shares = rec.shares;
      }
      if (!shares || shares <= 0) throw new Error('未识别到股数：请在指令中带股数（如 500股 / 0.5手），清仓可省略');
      const r = await runOp(side === 'buy' ? 'portfolio.buy' : 'portfolio.sell', { symbol: nn.code, shares, price: price ?? undefined }, tables);
      return { ...r, sentence: { text, interpreted: { side, symbol: nn.code, name: r.name ?? name, shares, price } } };
    }

    case 'portfolio.trades': {
      const limitN = Math.min(200, Math.max(1, num(args.count) || 50));
      const items = [...tables.trades.entries()]
        .map(([key, v]) => ({ ...v, key }))
        .sort((a, b) => (a.time < b.time ? 1 : -1))
        .slice(0, limitN);
      return { items };
    }

    case 'portfolio.daypnl': {
      // 每日盈亏记录列表：最近在前；先在全量记录上按月汇总 monthly（避免受 count 截断影响），再按可选 month 筛选与截断明细
      if (!tables.daily) throw new Error('daily 表未初始化');
      const limitN = Math.min(500, Math.max(1, num(args.count) || 30));
      const allItems = [...tables.daily.entries()]
        .map(([, v]) => v)
        .filter((r) => r && typeof r.date === 'string' && r.date.length >= 7)
        .sort((a, b) => (a.date < b.date ? 1 : -1));
      // 旧记录没有日内最高/最低字段时，从该日盘中采样点只读补齐（不改写已有记录）。
      // 月度「日内最高累计」基于全量记录（不受 count/month 截断），因此这里对全量记录补齐。
      const needExtremes = allItems.some((r) => r.maxDayPnl == null || r.minDayPnl == null);
      const intradayExtremes = new Map();
      if (needExtremes) {
        for (const [, p] of (tables.intraday?.entries?.() || [])) {
          if (!p || typeof p.date !== 'string' || typeof p.totalDayPnl !== 'number' || !Number.isFinite(p.totalDayPnl)) continue;
          let e = intradayExtremes.get(p.date);
          if (!e) {
            e = { maxDayPnl: p.totalDayPnl, minDayPnl: p.totalDayPnl, maxDayPnlAt: p.t || null, minDayPnlAt: p.t || null };
            intradayExtremes.set(p.date, e);
          } else {
            if (p.totalDayPnl > e.maxDayPnl) { e.maxDayPnl = p.totalDayPnl; e.maxDayPnlAt = p.t || null; }
            if (p.totalDayPnl < e.minDayPnl) { e.minDayPnl = p.totalDayPnl; e.minDayPnlAt = p.t || null; }
          }
        }
      }
      const filledItems = needExtremes ? allItems.map((r) => {
        if (r.maxDayPnl != null && r.minDayPnl != null) return r;
        const ex = intradayExtremes.get(r.date);
        if (!ex) return r;
        return {
          ...r,
          ...(r.maxDayPnl == null ? { maxDayPnl: ex.maxDayPnl, maxDayPnlAt: ex.maxDayPnlAt } : {}),
          ...(r.minDayPnl == null ? { minDayPnl: ex.minDayPnl, minDayPnlAt: ex.minDayPnlAt } : {}),
        };
      }) : allItems;
      const byMonth = new Map();
      for (const r of filledItems) {
        const m = r.date.slice(0, 7);
        if (!byMonth.has(m)) byMonth.set(m, []);
        byMonth.get(m).push(r);
      }
      const monthly = [...byMonth.entries()].map(([month, rows]) => {
        let sumDayPnl = 0;
        let pnlDays = 0;
        let sumBase = 0;
        let baseDays = 0;
        let sumOp = 0;
        let opDays = 0;
        let sumMax = 0;
        let maxDays = 0;
        let winDays = 0;
        let lossDays = 0;
        let flatDays = 0;
        let bestDay = null;
        let worstDay = null;
        for (const r of rows) {
          if (typeof r.totalDayPnl === 'number' && Number.isFinite(r.totalDayPnl)) {
            sumDayPnl += r.totalDayPnl;
            pnlDays += 1;
            if (r.totalDayPnl > 0) winDays += 1;
            else if (r.totalDayPnl < 0) lossDays += 1;
            else flatDays += 1;
            if (!bestDay || r.totalDayPnl > bestDay.totalDayPnl) bestDay = { date: r.date, totalDayPnl: r.totalDayPnl };
            if (!worstDay || r.totalDayPnl < worstDay.totalDayPnl) worstDay = { date: r.date, totalDayPnl: r.totalDayPnl };
          }
          if (typeof r.totalBaseDayPnl === 'number' && Number.isFinite(r.totalBaseDayPnl)) {
            sumBase += r.totalBaseDayPnl;
            baseDays += 1;
          }
          if (typeof r.totalOpDayPnl === 'number' && Number.isFinite(r.totalOpDayPnl)) {
            sumOp += r.totalOpDayPnl;
            opDays += 1;
          }
          if (typeof r.maxDayPnl === 'number' && Number.isFinite(r.maxDayPnl)) {
            sumMax += r.maxDayPnl;
            maxDays += 1;
          }
        }
        return compact({
          month,
          days: rows.length,
          pnlDays,
          totalDayPnl: pnlDays > 0 ? +sumDayPnl.toFixed(2) : null,
          // 各交易日日内最高盈亏的直接加总（仅统计有日内最高数据的交易日；非可实现收益，仅供复盘参考）
          maxDays,
          totalMaxDayPnl: maxDays > 0 ? +sumMax.toFixed(2) : null,
          baseDays,
          // 仅当整月全部交易日均有不操作基准字段时汇总，避免历史过渡月跨口径失真
          totalBaseDayPnl: baseDays === rows.length && baseDays > 0 ? +sumBase.toFixed(2) : null,
          opDays,
          totalOpDayPnl: opDays > 0 ? +sumOp.toFixed(2) : null,
          winDays,
          lossDays,
          flatDays,
          bestDay: bestDay || undefined,
          worstDay: worstDay || undefined,
          endAssets: rows[0]?.totalAssets ?? null,
          endCash: rows[0]?.cash ?? null,
          firstDate: rows[rows.length - 1]?.date,
          lastDate: rows[0]?.date,
        });
      });
      const rawMonth = args.month != null ? String(args.month).trim() : '';
      const monthFilter = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : '';
      const filtered = monthFilter ? filledItems.filter((r) => r.date.startsWith(monthFilter)) : filledItems;
      const items = filtered.slice(0, limitN);
      return compact({
        items,
        monthly,
        totalDays: allItems.length,
        month: monthFilter || undefined,
        today: bjDay(new Date().toISOString()),
      });
    }

    case 'portfolio.intraday': {
      // 盘中每分钟盈亏采样（9:25–15:00）：args.date 缺省=今天；按 minutes 升序返回。
      // 带今日收盘记录（若有）与最新采样时间，便于前端标注与显示刷新状态。
      if (!tables.intraday) throw new Error('intraday 表未初始化');
      const date = args.date ? String(args.date) : bjDay(new Date().toISOString());
      const items = [...tables.intraday.entries()]
        .map(([, v]) => v)
        .filter((p) => p && p.date === date && p.totalDayPnl != null)
        .sort((a, b) => a.minutes - b.minutes);
      const dailyRec = tables.daily?.get?.(date) || null;
      const last = items[items.length - 1] || null;
      // 盈亏水位：当前值在当日高低区间中的相对位置 0~100（0=贴着最低，100=创出新高）。
      // 基准=最高−最低（当日振幅）；振幅过小（<1e-6，全程无波动）无法定位高低，水位记 50（中性）。
      const pMax = items.length ? items.reduce((m, p) => (p.totalDayPnl > m.totalDayPnl ? p : m), items[0]) : null;
      const pMin = items.length ? items.reduce((m, p) => (p.totalDayPnl < m.totalDayPnl ? p : m), items[0]) : null;
      const range = pMax && pMin ? pMax.totalDayPnl - pMin.totalDayPnl : 0;
      // 水位可信度：采样过少（<10 个点）或当前时间尚早（<10:00，极值锚点易被开盘噪声锁定）时降权，
      // 前端据此把水位徽章置灰并提示「早段参考性有限」；振幅过小（<1e-6）同样不可信。
      const early = last ? last.minutes < 600 : true; // 600 = 10:00
      const reliable = !!last && items.length >= 10 && !early && range > 1e-6;
      // 指数水位对照：沪深300 / 科创50 / 创业板指 当日分时序列，与账户同一公式（当前在日内高低区间中的位置），
      // 用于分离市场因素、判断账户强弱是「跟随大盘」还是「超越大盘」。三条指数并行拉取，单条失败不影响其它。
      let indexWaters;
      if (last) {
        try {
          const { fetchIndexIntraday } = await import('./energy.js');
          const defs = INDEX_WATER_DEFS;
          const rows = await Promise.all(defs.map(async (d) => {
            try {
              const idx = await fetchIndexIntraday(d.secid, date);
              const rawPts = idx?.points || [];
              if (rawPts.length < 2) return null;
              const rawMins = Array.isArray(idx?.minutes) && idx.minutes.length === rawPts.length
                ? idx.minutes
                : rawPts.map((_, i) => indexMinuteAt(i));
              const pts = [];
              const mins = [];
              for (let i = 0; i < rawPts.length; i++) {
                if (rawMins[i] <= last.minutes) {
                  pts.push(rawPts[i]);
                  mins.push(rawMins[i]);
                }
              }
              if (pts.length < 2) return null;
              const ilo = Math.min(...pts), ihi = Math.max(...pts);
              const icur = pts[pts.length - 1];
              if (icur == null) return null;
              const irg = ihi - ilo;
              const water = irg > 1e-9 ? Math.round(((icur - ilo) / irg) * 100) : 50;
              const series = pts.map((v, i) => ({ m: mins[i], w: irg > 1e-9 ? Math.round(((v - ilo) / irg) * 100) : 50 }));
              return { key: d.key, name: d.name, secid: d.secid, water, value: icur, low: ilo, high: ihi, series };
            } catch { return null; }
          }));
          const ok = rows.filter(Boolean);
          if (ok.length) indexWaters = Object.fromEntries(ok.map((r) => [r.key, r]));
        } catch { /* 指数数据失败不影响主结果 */ }
      }
      return compact({
        date,
        items,
        today: bjDay(new Date().toISOString()),
        max: pMax,
        min: pMin,
        first: items[0] || null,
        last,
        close: dailyRec || undefined,
        sampledAt: last?.ts ?? undefined,
        range: range || undefined,
        water: last && pMax && pMin ? (range > 1e-6 ? Math.round(((last.totalDayPnl - pMin.totalDayPnl) / range) * 100) : 50) : undefined,
        waterReliable: reliable,
        drawdown: last && pMax && last.totalDayPnl < pMax.totalDayPnl ? Math.round(pMax.totalDayPnl - last.totalDayPnl) : 0, // 峰值回撤金额（元）
        indexWater: indexWaters?.hs300?.water, // 兼容字段：沪深300 水位（与 indexWaters.hs300.water 相同）
        indexWaters,
      });
    }

    case 'portfolio.daypnlRecord': {
      // 手动一键记录当日账户盈亏：当日已有记录则覆盖（返回 overwritten + 旧值）
      const date = bjDay(new Date().toISOString());
      const prev = tables.daily?.get?.(date) || null;
      const record = await recordDailyPnl(tables, 'manual');
      return compact({ ...record, overwritten: !!prev, prevTotalDayPnl: prev?.totalDayPnl ?? undefined });
    }

    case 'portfolio.reset': {
      // 重置模拟仓：清空持仓、流水与现金账户，回到初始资金（保留现有持仓则按成本价折算为初始投入）
      const keepPositions = !!args.keepPositions;
      let seedCost = 0;
      for (const k of tables.positions.keys()) {
        const r = tables.positions.get(k);
        if (r?.shares && r?.costPrice) seedCost += r.shares * r.costPrice;
        if (!keepPositions) tables.positions.delete(k);
      }
      for (const k of tables.trades.keys()) tables.trades.delete(k);
      const initial = +(INITIAL_CASH + (keepPositions ? seedCost : 0)).toFixed(2);
      const acct = { cash: INITIAL_CASH, initial, updatedAt: new Date().toISOString() };
      tables.cash.put(CASH_KEY, acct);
      return { reset: true, cash: acct.cash, initial: acct.initial, keptPositions: keepPositions };
    }

    case 'news': {
      const type = args.type || 'news';
      const n = Math.min(50, Math.max(1, num(args.count) || 20));
      if (type === 'news') return { title: 'A股快讯', items: await getNews({ count: n }) };
      if (type === 'announcement') {
        const code = args.symbol ? normalizeSymbols([args.symbol])[0]?.code : undefined;
        const items = await getAnnouncements({ symbol: code, count: n });
        return { title: code ? `${code} 公告` : 'A股公告', items: items.map((i) => ({ ...i, date: i.noticeDate })) };
      }
      if (type === 'lhb') {
        const items = await getLhb({ count: n });
        return { title: '龙虎榜', items: items.map((i) => ({ ...i, title: `${i.code} ${i.name} 净买额 ${i.netBuyAmt != null ? (i.netBuyAmt / 10000).toFixed(0) : '-'} 万` })) };
      }
      throw new Error(`未知资讯类型：${type}`);
    }

    case 'backtest': {
      const n = normalizeSymbols([args.symbol])[0];
      if (!n) throw new Error(`无效的 A股代码：${args.symbol}`);
      const { bars } = await getKline(n, { period: 'day', limit: num(args.limit) || 250 });
      const params = {};
      if (args.fast) params.fast = num(args.fast);
      if (args.slow) params.slow = num(args.slow);
      if (args.rsiLow) params.low = num(args.rsiLow);
      if (args.rsiHigh) params.high = num(args.rsiHigh);
      const result = runBacktest(bars, args.strategy || 'ma_cross', params, { initial: num(args.initial) || 100000 });
      return { symbol: n.code, ...result };
    }

    case 'alerts.list': {
      const items = [];
      for (const [, rec] of tables.alerts.entries()) items.push(rec);
      return { items };
    }

    case 'alerts.create': {
      const n = normalizeSymbols([args.symbol])[0];
      if (!n) throw new Error('请提供有效的 A股代码');
      if (!args.condition || args.value == null) throw new Error('请提供有效的条件与阈值');
      const names = await namesFor([n.code]);
      const rec = {
        id: randomUUID(), symbol: n.code, name: names.get(n.code) ?? n.code,
        condition: args.condition, value: num(args.value), enabled: true,
        createdAt: new Date().toISOString(),
      };
      await tables.alerts.put(rec.id, rec);
      return { items: [rec] };
    }

    case 'alerts.delete': {
      if (!args.id) throw new Error('请提供要删除的规则 ID');
      await tables.alerts.delete(args.id);
      return { items: [] };
    }

    default:
      throw new Error(`未知操作：${op}`);
  }
}

export { strategies, SORT_MAP };
