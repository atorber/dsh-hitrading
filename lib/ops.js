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
import { getMarketEnergy } from './energy.js';
import { getPowerful, getTradeDates } from './powerful.js';
import { getLimitUp } from './limitup.js';
import { getAuction } from './auction.js';
import { getWeibos } from './weibo.js';
import { syncConfigGet, syncConfigSet, syncTest, syncPush, syncPull, syncRollback } from './sync.js';
import { versionInfo } from './version.js';

/** T-n 涨跌幅的周期集合：T-n = 最新价较 T-(n+1) 日收盘的累计涨跌幅（近 n+1 个交易日，T-1 即近 2 日累计）。 */
export const PCT_N = [1, 2, 3, 4, 5, 10, 15, 20, 30];

/** 日K收盘缓存：T-n 基准为已收盘价，日内不变，缓存 5 分钟即可。 */
const klineCache = new TtlCache();
const KLINE_TTL_MS = 5 * 60_000;

/** 取最近 31 根日K（带缓存）；失败返回 []。 */
async function closeBars(code) {
  const cached = klineCache.get(code);
  if (cached) return cached;
  try {
    const n = normalizeSymbols([code])[0];
    if (!n) return [];
    const { bars } = await getKline(n, { period: 'day', limit: PCT_N[PCT_N.length - 1] + 2 });
    klineCache.set(code, bars, KLINE_TTL_MS);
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
export async function recordDailyPnl(tables, source = 'manual') {
  if (!tables?.daily) throw new Error('daily 表未初始化');
  const date = bjDay(new Date().toISOString());
  const list = await runOp('portfolio.list', {}, tables);
  const rec = {
    date,
    cash: list.cash ?? null,
    totalValue: list.totalValue ?? null,
    totalAssets: list.totalAssets ?? null,
    totalPnl: list.totalPnl ?? null,
    totalDayPnl: list.totalDayPnl ?? null,
    positions: (list.items || []).length,
    recordedAt: new Date().toISOString(),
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
// key = `${date}:${hhmm}`，值 = { date, t: 'hh:mm', minutes, cash, totalValue, totalAssets, totalPnl, totalDayPnl, positions, ts }。
// 15:00 收盘自动记录（captureDailyPnlAuto）写入 daily 表后，同一日期的采样点保持不动——
// 趋势图始终读 intraday，日终记录读 daily，两者按 date 关联、互不干扰。
export async function captureIntradayPnl(tables) {
  if (!tables?.intraday) throw new Error('intraday 表未初始化');
  const now = new Date();
  const date = bjDay(now.toISOString());
  if (!date) return { ok: false, reason: 'bad-date' };
  // 北京时间分钟数：0:00 起算
  const bjMin = ((now.getTime() + 8 * 3600_000) % 86_400_000) / 60_000; // 0..1439.x
  const hm = `${String(Math.floor(bjMin / 60)).padStart(2, '0')}:${String(Math.floor(bjMin % 60)).padStart(2, '0')}`;
  // 9:25 = 565, 15:00 = 900；窗口外不采样（15:00 后由收盘记录兜底当日终值）
  if (bjMin < 565 || bjMin >= 900) return { ok: false, reason: 'outside-window' };
  if (new Date(now.getTime() + 8 * 3600_000).getUTCDay() % 6 === 0) return { ok: false, reason: 'weekend' };
  // 已有同一分钟采样点则跳过（定时器 60s 间隔，幂等）
  const key = `${date}:${hm}`;
  if (tables.intraday.get(key)) return { ok: false, reason: 'exists' };
  const list = await runOp('portfolio.list', {}, tables);
  const point = {
    date,
    t: hm,
    minutes: Math.round(bjMin),
    cash: list.cash ?? null,
    totalValue: list.totalValue ?? null,
    totalAssets: list.totalAssets ?? null,
    totalPnl: list.totalPnl ?? null,
    totalDayPnl: list.totalDayPnl ?? null,
    positions: (list.items || []).length,
    ts: now.toISOString(),
  };
  tables.intraday.put(key, point);
  return { ok: true, point };
}


export async function runOp(op, args = {}, tables) {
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
      const codes = [...tables.positions.keys()];
      const quotes = await getQuotes(normalizeSymbols(codes)).catch(() => ({ quotes: [] }));
      const qmap = new Map(quotes.quotes.map((q) => [q.code, q]));
      const todayAgg = todayTradesOf(tables);
      // 累计已实现盈亏（真实落袋）：从全部成交流水按时间正序重算每只股票的摊薄成本路径，
      // 每笔卖出兑现 (卖出金额 − 卖出时摊薄成本 × 股数)；清仓后重置，再买入重新起算。
      // 注意：本系统采用「摊薄成本」口径（卖出盈亏摊入剩余持仓成本，与主流券商模拟盘一致），
      // 因此 持仓浮盈(totalPnl) 已含被摊入的已兑现盈亏，浮盈+已实现 ≠ 净盈亏。
      // 无歧义的净盈亏口径：netPnl = totalAssets − initialTotal（严格恒等），见下方返回值。
      const realizedPnl = (() => {
        if (!tables.trades) return 0;
        const st = new Map(); // code → { shares, buySum, sellSum }
        let realized = 0;
        const all = [...tables.trades.entries()].map(([, v]) => v).filter((t) => t && t.symbol)
          .sort((a, b) => (a.time < b.time ? -1 : 1));
        for (const t of all) {
          const cur = st.get(t.symbol) || { shares: 0, buySum: 0, sellSum: 0 };
          if (t.side === 'buy') {
            cur.shares += t.shares || 0;
            cur.buySum += t.amount || 0;
          } else {
            const sh = t.shares || 0;
            const avgCost = cur.shares > 0 ? (cur.buySum - cur.sellSum) / cur.shares : 0; // 卖出时点的摊薄成本（与 buy/sell 写入口径一致）
            realized += (t.amount || 0) - avgCost * sh;
            cur.sellSum += t.amount || 0;
            cur.shares -= sh;
            if (cur.shares <= 1e-9) { cur.shares = 0; cur.buySum = 0; cur.sellSum = 0; } // 清仓重置，再买重新起算
          }
          st.set(t.symbol, cur);
        }
        return +realized.toFixed(2);
      })();
      const items = [];
      let totalPnl = 0;
      let totalValue = 0;
      let totalDayPnl = 0;
      for (const code of codes) {
        const rec = tables.positions.get(code);
        const q = qmap.get(code);
        const price = q?.price ?? null;
        const marketValue = price != null && rec ? +(price * rec.shares).toFixed(2) : null;
        const pnl = price != null && rec ? +((price - rec.costPrice) * rec.shares).toFixed(2) : null;
        const pnlPct = rec?.costPrice ? +(((price - rec.costPrice) / rec.costPrice) * 100).toFixed(2) : null;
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
        if (rec && price != null && prevClose != null) {
          const overnight0 = rec.shares + soldToday - boughtToday; // 日初持股
          const soldFromOvernight = Math.min(soldToday, Math.max(overnight0, 0));
          const soldFromToday = soldToday - soldFromOvernight;
          dayPnl = change * (overnight0 - soldFromOvernight)
            + (avgBuy != null ? (price - avgBuy) * (boughtToday - soldFromToday) : 0)
            + (avgSell != null ? (avgSell - prevClose) * soldFromOvernight : 0)
            + (avgSell != null && avgBuy != null ? (avgSell - avgBuy) * soldFromToday : 0);
          dayPnl = +dayPnl.toFixed(2);
        }
        if (pnl != null) totalPnl += pnl;
        if (marketValue != null) totalValue += marketValue;
        if (dayPnl != null) totalDayPnl += dayPnl;
        items.push({ symbol: code, name: rec?.name ?? q?.name ?? code, shares: rec?.shares, costPrice: rec?.costPrice, price, pctChange: q?.pctChange ?? null, marketValue, pnl, pnlPct, dayPnl,
          ...(boughtToday || soldToday ? { dayBought: boughtToday, daySold: soldToday, dayAvgBuy: avgBuy != null ? +avgBuy.toFixed(4) : null, dayAvgSell: avgSell != null ? +avgSell.toFixed(4) : null } : {}) });
      }
      // 现金账户首次访问时初始化：171 万 + 既有持仓按成本价折算的初始投入（迁移现有建仓）。
      // 放在 list 里而非首次交易里，确保打开模拟仓即可看到现金与总资产。
      const cashAcct = cashOf(tables);
      // 恒等式与口径（摊薄成本记账）：
      //   netPnl(累计净盈亏) = totalAssets − initialTotal —— 唯一无歧义口径，严格成立；
      //     未清仓且价格未动 → 0；从未清仓的亏损状态 → <0；有清仓兑现或浮盈 → >0。
      //   totalPnl（持仓浮盈）按「现价 − 摊薄成本」计：摊薄口径下卖出盈亏会摊低剩余成本，
      //     故浮盈中含被摊入的已实现盈亏，浮盈+已实现 ≠ 净盈亏（差额 = 摊入量）。
      //   为保证三项展示自洽，另给 floatAdj = netPnl − realizedPnl（倒挤的持仓贡献）。
      const netPnl = cashAcct && cashAcct.initial != null && cashAcct.cash != null && totalValue != null
        ? +(cashAcct.cash + totalValue - cashAcct.initial).toFixed(2) : null;
      const floatAdj = netPnl != null ? +(netPnl - realizedPnl).toFixed(2) : null;
      return { items, totalPnl: +totalPnl.toFixed(2), totalValue: +totalValue.toFixed(2), totalDayPnl: +totalDayPnl.toFixed(2), realizedPnl, netPnl, floatAdj, cash: cashAcct?.cash ?? null, initialCash: cashAcct?.initial ?? null, totalAssets: cashAcct ? +(cashAcct.cash + totalValue).toFixed(2) : null };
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
      const n = normalizeSymbols([args.symbol])[0];
      if (!n) throw new Error('请提供有效的 A股代码');
      const shares = num(args.shares);
      if (!shares || shares <= 0) throw new Error('请提供有效的股数（正整数）');
      const rec = tables.positions.get(n.code);
      const names = await namesFor([n.code]);
      const name = names.get(n.code) ?? rec?.name ?? n.code;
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
        // 加权成本：(旧股数×旧成本 + 本次金额) / (旧股数+本次股数)
        const totalShares = (cur?.shares || 0) + shares;
        const costPrice = cur?.shares ? +(((cur.shares * cur.costPrice) + amount) / totalShares).toFixed(4) : price;
        tables.positions.put(n.code, { symbol: n.code, name, shares: totalShares, costPrice, openedAt: cur?.openedAt ?? new Date().toISOString() });
        tables.cash.put(CASH_KEY, { ...acct, cash: +(acct.cash - amount).toFixed(2), updatedAt: new Date().toISOString() });
        pushTrade(tables, { symbol: n.code, name, side, price, shares, amount });
        return compact({ side, symbol: n.code, name, price, shares, amount, cash: +(acct.cash - amount).toFixed(2), negativeCash: acct.cash - amount < -1e-6, position: { shares: totalShares, costPrice } });
      }

      // sell：校验持仓
      if (!rec || !rec.shares) throw new Error(`未持有 ${n.code}，无法卖出`);
      if (shares > rec.shares) throw new Error(`卖出股数超过持仓：持有 ${rec.shares}，请求卖出 ${shares}`);
      const left = rec.shares - shares;
      let costAfter = rec.costPrice;
      if (left > 0) {
        // 摊薄成本：卖出后 成本 =（原成本×原股数 − 卖出金额）/ 剩余股数（盈利摊低、亏损摊高），下限 0
        const diluted = (rec.costPrice * rec.shares - amount) / left;
        costAfter = Math.max(+diluted.toFixed(4), 0);
        tables.positions.put(n.code, { ...rec, name, shares: left, costPrice: costAfter });
      } else {
        tables.positions.delete(n.code);
      }
      tables.cash.put(CASH_KEY, { ...acct, cash: +(acct.cash + amount).toFixed(2), updatedAt: new Date().toISOString() });
      pushTrade(tables, { symbol: n.code, name, side, price, shares, amount });
      return compact({ side, symbol: n.code, name, price, shares, amount, cash: +(acct.cash + amount).toFixed(2), position: left > 0 ? { shares: left, costPrice: costAfter } : null });
    }

    case 'portfolio.setCost': {
      // 手动调整持仓成本价（记账修正，不影响现金与流水）：调整后 盈亏 =（现价 − 新成本价）× 股数 自动重算
      const n = normalizeSymbols([args.symbol])[0];
      if (!n) throw new Error('请提供有效的 A股代码');
      const rec = tables.positions.get(n.code);
      if (!rec || !rec.shares) throw new Error(`未持有 ${n.code}，无法调整成本价`);
      const costPrice = num(args.costPrice);
      if (costPrice == null || costPrice <= 0) throw new Error('请提供有效的成本价（正数）');
      const prevCostPrice = rec.costPrice;
      tables.positions.put(n.code, { ...rec, costPrice: +costPrice.toFixed(4), costAdjustedAt: new Date().toISOString() });
      const names = await namesFor([n.code]);
      return { costAdjusted: true, symbol: n.code, name: names.get(n.code) ?? rec.name ?? n.code, shares: rec.shares, costPrice: +costPrice.toFixed(4), prevCostPrice };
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
        for (const [c, r] of tables.positions.entries()) { if (r.name === nameSeg) { code = c; name = r.name; break; } }
        if (!code) {
          for (const [c, r] of tables.watchlist.entries()) { if (r.name === nameSeg) { code = c; name = r.name; break; } }
        }
        if (!code) {
          const hits = await suggestStocks(nameSeg, { count: 5 }).catch(() => []);
          const exact = hits.find((h) => h.name === nameSeg);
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
      // 每日盈亏记录列表：最近在前；含 today 便于前端判断今日是否已记录
      if (!tables.daily) throw new Error('daily 表未初始化');
      const limitN = Math.min(500, Math.max(1, num(args.count) || 30));
      const items = [...tables.daily.entries()]
        .map(([, v]) => v)
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .slice(0, limitN);
      return { items, today: bjDay(new Date().toISOString()) };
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
      // 指数水位对照：沪深300 当日分时序列，与账户同一公式（当前在日内高低区间中的位置），用于分离市场因素。
      let indexWater;
      if (last) {
        try {
          const { fetchIndexIntraday } = await import('./energy.js');
          const idx = await fetchIndexIntraday('1.000300', date);
          const ip = idx?.points || [];
          if (ip.length >= 2) {
            const ilo = Math.min(...ip), ihi = Math.max(...ip);
            // 与账户同口径取「截至最后采样时刻」的最新指数值（trends 从 9:30 起每分钟一档）
            const cut = Math.max(0, ip.length - 1 - Math.max(0, Math.round((900 - last.minutes) / 1)));
            const icur = ip[Math.min(ip.length - 1, Math.max(0, cut))];
            if (icur != null && ihi - ilo > 1e-9) indexWater = Math.round(((icur - ilo) / (ihi - ilo)) * 100);
          }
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
        indexWater,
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
