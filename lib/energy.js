// 市场量能：沪深京三市日成交额（亿元）+ 主要指数当日涨跌幅。
// 数据源：东方财富 push2his 指数日 K（f57=成交额，f59=涨跌幅），免费接口。
// 另含近 5 个交易日分钟成交额（腾讯分时）：各交易日开盘起截至每一分钟的累计成交额，用于历史同期对比。
import { fetchJson, fetchText } from './http.js';
import { TtlCache } from './cache.js';

const EM_KLINE = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const SECIDS = {
  sh: '1.000001',   // 上证指数 —— 沪市全市场
  sz: '0.399106',   // 深证综指 —— 深市全市场
  bj: '0.899050',   // 北证50 —— 京市（成分股口径，北交所无全市场指数）
  cyb: '0.399006',  // 创业板指
  kc: '1.000688',   // 科创50
};
const FIELDS2 = 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';
const YI = 1e8;
const TTL_MS = 3 * 60_000;
const CLOSED_TTL_MS = 30 * 60_000;   // 收盘后日级数据不再变化，缓存拉长，减少对数据源的请求
const cache = new TtlCache();

/** 取单个指数最近 limit 根日K：[{date, close, amount(亿), pct}]。 */
async function indexBars(secid, limit) {
  const url = `${EM_KLINE}?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=${FIELDS2}` +
    `&klt=101&fqt=0&end=20500101&lmt=${limit}`;
  const data = await fetchJson(url, { timeoutMs: 9000 });
  const rows = data?.data?.klines;
  if (!Array.isArray(rows)) throw new Error(`指数 ${secid} 无数据`);
  return rows.map((line) => {
    const f = String(line).split(',');
    return {
      date: f[0],
      close: Number(f[2]),
      amount: Number(f[6]) / YI,   // 成交额，亿元
      pct: Number(f[8]),           // 涨跌幅，%
    };
  });
}

/** 最近 n 个交易日的滚动均值；不足 n 的返回 null。 */
function rollingMean(values, n) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i] ?? 0;
    if (i >= n) sum -= values[i - n] ?? 0;
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
}

const round1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const round2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const minuteText = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// ===== 量能回退源（腾讯）：指数成交量（手）做趋势代理 =====
const QQ_KLINE = 'https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param=';
/** 腾讯指数日K：[{date, volume(手), close}]。 */
async function qqIndexBars(code, limit) {
  // newfqkline：day 数组第 6 列成交量（手）、第 9 列成交额（万元）——真实历史成交额
  const t = await fetchText(`https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=${code},day,,,${limit},qfq`, { timeoutMs: 9000 });
  const d = JSON.parse(t);
  const key = Object.keys(d.data || {})[0];
  const arr = d.data?.[key]?.day || d.data?.[key]?.qfqday || [];
  return arr.map((row) => ({
    date: row[0],
    volume: Number(row[5]) || 0,
    close: Number(row[2]) || null,
    amountYi: row[8] != null && Number(row[8]) > 0 ? round1(Number(row[8]) / 1e4) : null,
  }));
}

/** 由收盘序列计算每日涨跌幅（%）：[{date, pct}]，首日为 null。 */
function pctFromCloses(bars) {
  const map = new Map(bars.map((b) => [b.date, b.close]));
  const out = new Map();
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].close;
    if (prev && bars[i].close != null) out.set(bars[i].date, round2((bars[i].close / prev - 1) * 100));
  }
  return { map, out };
}


/**
 * 腾讯回退：沪深指数成交量 × 系数 = 近似成交额（亿）。
 * 趋势形态与放量/缩量判定保真；绝对金额为近似值（notes 标注）。
 */
async function energyFromQQ(days) {
  const want = days + 6;
  const [sh, sz, bj, cyb, kc] = await Promise.all([
    qqIndexBars('sh000001', want),
    qqIndexBars('sz399106', want),
    qqIndexBars('bj899050', Math.min(want, 30)).catch(() => []),
    qqIndexBars('sz399006', want).catch(() => []),   // 创业板指
    qqIndexBars('sh000688', want).catch(() => []),   // 科创50
  ]);
  const bjMap = new Map(bj.map((b) => [b.date, b.amountYi]));
  const { out: pctShMap } = pctFromCloses(sh);
  const { out: pctCybMap } = pctFromCloses(cyb);
  const { out: pctKcMap } = pctFromCloses(kc);

  // 全历史真实成交额（腾讯 newfqkline 第 9 列，万元）。个别日期缺额时按该指数
  // 近 5 日「额/量」比 × 当日量补齐，仅在数据源缺失时兜底。
  const ratioOf = (bars) => {
    const pairs = bars.filter((b) => b.amountYi != null && b.volume > 0).slice(-5);
    if (!pairs.length) return null;
    return pairs.reduce((a, b) => a + b.amountYi / (b.volume / 1e8), 0) / pairs.length;
  };
  const fillYi = (b, ratio) => (b.amountYi != null ? b.amountYi : b.volume > 0 && ratio ? round1((b.volume / 1e8) * ratio) : null);
  const shRatio = ratioOf(sh);
  const szRatio = ratioOf(sz);
  const bjRatio = ratioOf(bj);

  const all = sh.map((b) => {
    const shYi = fillYi(b, shRatio);
    const szYi = fillYi(sz.find((x) => x.date === b.date) || { volume: 0, amountYi: null }, szRatio);
    const bjYi = fillYi(bj.find((x) => x.date === b.date) || { volume: 0, amountYi: null }, bjRatio);
    return {
      date: b.date, sh: shYi, sz: szYi, bj: bjYi, total: shYi != null && szYi != null ? round1(shYi + szYi + (bjYi || 0)) : null,
      pctSh: pctShMap.get(b.date) ?? null,
      pctCyb: pctCybMap.get(b.date) ?? null,
      pctKc: pctKcMap.get(b.date) ?? null,
    };
  });
  const totals = all.map((r) => r.total).filter((v) => v != null);
  const ma5All = rollingMean(all.map((r) => r.total), 5);
  const series = all.slice(-days).map((r, i) => {
    const idx = all.length - days + i;
    const prev = idx > 0 ? all[idx - 1].total : null;
    return {
      ...r,
      delta: r.total != null && prev != null ? round1(r.total - prev) : null,
      ma5: ma5All[idx] != null ? round1(ma5All[idx]) : null,
    };
  });

  const latest = all[all.length - 1];
  const lastTotal = series[series.length - 1].total;
  const ma5 = series[series.length - 1].ma5 ?? null;
  const prevTotal = series.length > 1 ? series[series.length - 2].total : null;
  const windowTotals = series.map((r) => r.total).filter((v) => v != null);
  const vsMa5 = lastTotal != null && ma5 ? round2((lastTotal / ma5 - 1) * 100) : null;
  const status = vsMa5 == null ? '-' : vsMa5 >= 10 ? '放量' : vsMa5 <= -10 ? '缩量' : '平量';

  return {
    days,
    series,
    stats: {
      date: latest.date,
      total: round1(lastTotal),
      delta: lastTotal != null && prevTotal != null ? round1(lastTotal - prevTotal) : null,
      ma5: ma5 != null ? round1(ma5) : null,
      rangeAvg: windowTotals.length ? round1(windowTotals.reduce((a, b) => a + b, 0) / windowTotals.length) : null,
      rangeMax: windowTotals.length ? round1(Math.max(...windowTotals)) : null,
      rangeMin: windowTotals.length ? round1(Math.min(...windowTotals)) : null,
      pctSh: latest.pctSh ?? null,
      pctCyb: latest.pctCyb ?? null,
      pctKc: latest.pctKc ?? null,
      vsMa5Pct: vsMa5,
      status,
    },
    notes: {
      sh: '上证指数真实成交额（腾讯日K）',
      sz: '深证综指真实成交额（腾讯日K）',
      bj: '北证50真实成交额（腾讯日K）',
      total: '沪 + 深 + 京（真实值）',
      status: `最新交易日合计较 5 日均额 ${vsMa5 == null ? '-' : (vsMa5 >= 0 ? '+' : '') + vsMa5 + '%'}，±10% 记为放量/缩量`,
      proxy: '东财数据源暂不可用，当前为腾讯日K真实成交额（沪+深+京）：与东财口径基本一致，极早期个别日期可能因数据源缺额而按「额/量」比兜底',
    },
    total: totals.length,
    source: 'tencent-real',
    fetchedAt: new Date().toISOString(),
  };
}

// ===== 涨跌家数 =====
const EM_ULIST = 'https://push2.eastmoney.com/api/qt/ulist.np/get';
const EM_ZT = 'https://push2ex.eastmoney.com/getTopicZTPool';
const EM_DT = 'https://push2ex.eastmoney.com/getTopicDTPool';
const EM_UT = '7eea3edcaed734bea9cbfc24409ed989';
const breadthCache = new TtlCache();
const BREADTH_TTL = 5 * 60_000;
const BREADTH_STALE_TTL = 60_000;   // 沿用旧结果时只缓存 1 分钟，尽快重试
const BREADTH_STALE_MS = 10 * 60_000; // 东财取不到时，最多沿用多久以前的涨跌家数

/** 涨停/跌停家数（东财涨停池/跌停池）。 */
async function limitCounts(date) {
  const key = date.replace(/-/g, '');
  const get = async (base) => {
    try {
      const url = `${base}?ut=${EM_UT}&dpt=wz.ztzt&Pageindex=0&pagesize=1000&sort=fbt%3Aasc&date=${key}`;
      const data = await fetchJson(url, { timeoutMs: 10_000, staleMs: 10 * 60_000 });
      return (data?.data?.pool || []).length;
    } catch { return null; }
  };
  const [zt, dt] = await Promise.all([get(EM_ZT), get(EM_DT)]);
  return { limitUp: zt, limitDown: dt };
}

/** 腾讯涨跌幅降序页（回退数据源）：{values(zdf), total}。 */
async function qqF3Page(offset) {
  const url = `https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList?board_code=aStock&sort_type=PriceRatio&direct=down&offset=${offset}&count=100`;
  const t = await fetchText(url, { timeoutMs: 10_000 });
  const d = JSON.parse(t);
  const list = d?.data?.rank_list || [];
  return {
    total: Number(d?.data?.total) || null,
    values: list.map((r) => (r.zdf !== undefined && r.zdf !== null && r.zdf !== '' ? Number(r.zdf) : null)),
  };
}

/**
 * 当日涨跌家数分布。
 * 主源：东财指数接口一次返回沪深京三市涨跌平家数（1 次请求）；
 * 东财不可用时自动回退腾讯 rank 翻页（涨停/跌停用 ±9.9% 近似，口径标注）。
 */
export async function getBreadth() {
  const hit = breadthCache.get('today');
  if (hit) return hit;
  try {
    return await breadthFromEM();
  } catch {
    return await breadthFromQQ();
  }
}

/**
 * 东财源：上证指数、深证综指、北证50 各自的上涨/下跌/平盘家数（f104/f105/f106）相加。
 * 原先按涨跌幅逐页翻全市场列表统计（14~31 次请求），是触发限流的主要原因之一。
 */
async function breadthFromEM() {
  const hit = breadthCache.get('em');
  if (hit) return hit;
  const url = `${EM_ULIST}?fltt=2&secids=1.000001,0.399106,0.899050&fields=f12,f14,f104,f105,f106`;
  const data = await fetchJson(url, { timeoutMs: 8000, staleMs: BREADTH_STALE_MS });
  const rows = Array.isArray(data?.data?.diff) ? data.data.diff : [];
  const pick = (row) => [row.f104, row.f105, row.f106].map((v) => (v == null || v === '-' ? NaN : Number(v)));
  if (rows.length < 3 || rows.some((r) => pick(r).some((v) => !Number.isFinite(v)))) {
    throw new Error('东财涨跌家数数据不完整');
  }
  const [up, down, flat] = rows.reduce((acc, r) => {
    const [u, d, f] = pick(r);
    return [acc[0] + u, acc[1] + d, acc[2] + f];
  }, [0, 0, 0]);
  const date = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const { limitUp, limitDown } = await limitCounts(date);
  const value = {
    date,
    up,
    down,
    flat,
    limitUp,
    limitDown,
    total: up + down + flat,
    upRatio: up + down > 0 ? Math.round((up / (up + down)) * 100) : null,
    staleAgeMs: data.staleAgeMs ?? null,
    fetchedAt: new Date().toISOString(),
  };
  value.source = 'eastmoney';
  breadthCache.set('em', value, value.staleAgeMs != null ? BREADTH_STALE_TTL : BREADTH_TTL);
  return value;
}

/** 腾讯回退源：PriceRatio 降序翻页，越过零轴后用 total 反推。 */
async function breadthFromQQ() {
  const hit = breadthCache.get('qq');
  if (hit) return hit;
  let up = 0;
  let flat = 0;
  let down = 0;
  let marketTotal = null;
  let seen = 0;
  let limitUp = 0;
  let limitDown = 0;
  for (let pn = 0; pn < 60; pn++) {
    const page = await qqF3Page(pn * 100);
    const { values, total } = page;
    if (marketTotal == null && total) marketTotal = total;
    if (!values.length) break;
    let crossed = false;
    for (const v of values) {
      seen += 1;
      if (v == null) continue;
      if (v > 9.9) limitUp += 1;
      if (v < -9.9) limitDown += 1;
      if (v > 0) up += 1;
      else if (v === 0) flat += 1;
      else { down += 1; crossed = true; }
    }
    if (crossed) {
      if (marketTotal) down += Math.max(0, marketTotal - seen);
      break;
    }
  }
  const date = new Date(Date.now() + (8 * 60 + new Date().getTimezoneOffset()) * 60_000)
    .toISOString().slice(0, 10);
  const value = {
    date,
    up,
    down,
    flat,
    limitUp: limitUp || null,
    limitDown: limitDown || null,
    total: up + down + flat,
    upRatio: up + down > 0 ? Math.round((up / (up + down)) * 100) : null,
    source: 'tencent',
    note: '涨停/跌停为 ±9.9% 近似口径（腾讯源）',
    fetchedAt: new Date().toISOString(),
  };
  breadthCache.set('qq', value, BREADTH_TTL);
  return value;
}

// ===== 情绪评估 =====
/** 量能档位（用户定义）：1万以下谨慎区；1.5万以上适度参与/强力做多。单位：亿元。 */
export function amountZone(yi) {
  if (yi == null) return { key: 'unknown', label: '-', hint: '量能数据不足' };
  if (yi < 10_000) return { key: 'caution', label: '谨慎区', hint: '日均成交额 1 万亿以下，尽量减少仓位' };
  if (yi >= 15_000) return { key: 'active', label: '参与区', hint: '1.5 万亿以上，赛道股结构性行情' };
  return { key: 'neutral', label: '过渡区', hint: '1 ~ 1.5 万亿之间，控制仓位观察' };
}

// ===== 指数分时（水位对照用） =====
// 东财 trends2 多 CDN 节点（按序回退，主域名偶发空回复）
const EM_TRENDS2_HOSTS = ['https://push2his.eastmoney.com', 'https://21.push2his.eastmoney.com', 'https://90.push2his.eastmoney.com'];
const idxIntradayCache = new TtlCache();

/**
 * 指数当日分时（1 分钟均价序列）。东财 trends2 免费接口（腾讯分钟线回退），完整交易日缓存 5 分钟，盘中缓存 1 分钟。
 * @param {string} secid 如 '1.000300'（沪深300）、'1.000688'（科创50）、'0.399006'（创业板指）
 * @param {string} date  交易日 YYYY-MM-DD（仅用于缓存 key 与日期过滤）
 * @returns {Promise<{secid:string,date:string,points:number[],minutes:number[]}|null>} points 与 minutes 严格等长（09:30=570 起，11:30=690，跳过午休接 13:01=781 至 15:00=900）；非当日/无数据返回 null
 */
export async function fetchIndexIntraday(secid, date) {
  const key = `idxIntraday:${secid}:${date}`;
  const hit = idxIntradayCache.get(key);
  if (hit !== undefined) return hit;
  let value = null;
  try {
    const headers = { Referer: 'https://quote.eastmoney.com/', 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' };
    let points = null;
    let minutes = null;
    // 主源：东财 trends2 多 CDN 节点
    for (const host of EM_TRENDS2_HOSTS) {
      try {
        const url = `${host}/api/qt/stock/trends2/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=1`;
        const data = await fetchJson(url, { timeoutMs: 8000, headers });
        const rows = data?.data?.trends;
        if (Array.isArray(rows) && rows.length) {
          // 行格式：'2026-12-01 09:30,open,close(avg),high,low,volume,amount,avgPrice' —— 日期取自行首，与请求 date 比对
          if (String(rows[0]).slice(0, 10) === date) {
            const pts = [];
            const mins = [];
            for (const line of rows) {
              const f = String(line).split(',');
              const tm = String(f[0] || '').slice(11, 16);
              const [hh, mm] = tm.split(':').map(Number);
              const val = Number(f[2]);
              if (/^\d{2}:\d{2}$/.test(tm) && Number.isInteger(hh) && Number.isInteger(mm) && Number.isFinite(val)) {
                pts.push(val);
                mins.push(hh * 60 + mm);
              }
            }
            if (pts.length) {
              points = pts;
              minutes = mins;
              break;
            }
          }
        }
      } catch { /* 下一个节点 */ }
    }
    // 回退源：腾讯分钟线（东财限流时），data.date=YYYYMMDD，行 '0930 4075.40 vol amt' → 现价（第 2 列）
    if (!points?.length) {
      try {
        const mkt = secid.split('.')[0] === '1' ? 'sh' : 'sz';
        const code = secid.split('.')[1];
        const tq = await fetchJson(`https://ifzq.gtimg.cn/appstock/app/minute/query?code=${mkt}${code}`, { timeoutMs: 8000, headers: { Referer: 'https://gu.qq.com/' } });
        const td = tq?.data?.[`${mkt}${code}`]?.data || {};
        const rows = td.data;
        const dstr = String(td.date || '');
        const d0 = dstr.length === 8 ? `${dstr.slice(0, 4)}-${dstr.slice(4, 6)}-${dstr.slice(6, 8)}` : '';
        if (Array.isArray(rows) && rows.length && d0 === date) {
          const pts = [];
          const mins = [];
          for (const line of rows) {
            const parts = String(line).trim().split(/\s+/);
            const tm = parts[0] || '';
            const hh = Number(tm.slice(0, 2));
            const mm = Number(tm.slice(2, 4));
            const val = Number(parts[1]);
            if (/^\d{4}$/.test(tm) && Number.isInteger(hh) && Number.isInteger(mm) && Number.isFinite(val)) {
              pts.push(val);
              mins.push(hh * 60 + mm);
            }
          }
          if (pts.length) {
            points = pts;
            minutes = mins;
          }
        }
      } catch { /* 回退也失败则 null */ }
    }
    if (points?.length) value = { secid, date, points, minutes };
  } catch { /* 网络/限流失败返回 null，调用方降级 */ }
  const ttlMs = value && value.points.length >= 240 ? 5 * 60_000 : 60_000;
  idxIntradayCache.set(key, value, ttlMs);
  return value;
}

// ===== 近 5 个交易日分钟成交额（当日累计成交额的历史同期对比） =====
const energyIntradayCache = new TtlCache();
const INTRADAY_DAYS = 5;

/** 是否处于交易时段附近（周一至周五 09:25–15:05，按本机时区；不排除节假日）。 */
function nearTradingSession(now = new Date()) {
  const day = now.getDay();
  if (day === 0 || day === 6) return false;
  const m = now.getHours() * 60 + now.getMinutes();
  return m >= 9 * 60 + 25 && m <= 15 * 60 + 5;
}

/** 北京时间的日期与当日分钟数（不依赖本机时区）。 */
function beijingClock(now = new Date()) {
  // 把时间整体后移 8 小时后按 UTC 读取，得到的正是北京时间的「日期 时:分」，与本机时区无关
  const bj = new Date(now.getTime() + 8 * 3600_000);
  return { date: bj.toISOString().slice(0, 10), minutes: bj.getUTCHours() * 60 + bj.getUTCMinutes() };
}

/**
 * 最新交易日是否尚未收盘：日 K 已出现当日一根，且北京时间未到 15:05。
 * 盘中这一根只是「截至当前时刻的累计值」，不能参与全天口径的比较（较前日、5 日均额、量能档位）。
 */
function isPartialDay(latestDate, now = new Date()) {
  const bj = beijingClock(now);
  return latestDate === bj.date && bj.minutes <= 15 * 60 + 5;
}

/** 量能状态：较基准 ±10% 记为放量/缩量，其余平量（日级基准=5 日均额，盘中基准=前一交易日同一时刻的累计值）。 */
export function volumeStatus(pct) {
  if (pct == null) return '-';
  return pct >= 10 ? '放量' : pct <= -10 ? '缩量' : '平量';
}

/** 腾讯分时接口：近 N 个交易日每分钟的累计成交额。东财分钟接口常被限流甚至直接断开连接，腾讯更稳定。 */
const QQ_MINUTE_HOST = 'https://web.ifzq.gtimg.cn';
const QQ_MINUTE_REFERER = 'https://gu.qq.com/';
/** 分钟成交额口径：沪市=上证指数、深市=深证综指。腾讯分时不提供北证50 的成交额，故分钟数据不含京市（约占三市合计的 1%）。 */
const QQ_MINUTE_CODES = { sh: 'sh000001', sz: 'sz399106' };
/** 交易分钟网格：09:30–11:30、13:01–15:00，共 241 个点（13:00 无成交，跳过）。 */
const SESSION_MINUTES = [
  ...Array.from({ length: 121 }, (_, i) => 9 * 60 + 30 + i),
  ...Array.from({ length: 120 }, (_, i) => 13 * 60 + 1 + i),
];
const MINUTE_INDEX = new Map(SESSION_MINUTES.map((m, i) => [m, i]));

/**
 * 解析腾讯多日分时 {data:{<code>:{data:[{date:'YYYYMMDD',data:['HHmm 价格 累计成交量 累计成交额(元)']}]}}}
 * → [{ date:'YYYY-MM-DD', cum:number[], coveredTo:number }]。
 * cum 为交易分钟网格上「开盘起截至该分钟的累计成交额（亿）」，缺数据的分钟沿用前一分钟的值；coveredTo 为最后一个有数据的分钟下标。
 */
function parseQQMinuteDays(payload, code) {
  const days = payload?.data?.[code]?.data;
  if (!Array.isArray(days)) return [];
  const out = [];
  for (const day of days) {
    const d = String(day?.date || '');
    const rows = Array.isArray(day?.data) ? day.data : [];
    if (!/^\d{8}$/.test(d) || !rows.length) continue;
    const cum = new Array(SESSION_MINUTES.length);
    let coveredTo = -1;
    for (const row of rows) {
      const f = String(row).split(/\s+/);
      const idx = MINUTE_INDEX.get(Number(f[0].slice(0, 2)) * 60 + Number(f[0].slice(2)));
      const amount = Number(f[3]);
      if (idx == null || !Number.isFinite(amount)) continue;
      cum[idx] = round1(amount / YI);
      coveredTo = Math.max(coveredTo, idx);
    }
    for (let i = 0; i <= coveredTo; i++) {
      if (cum[i] == null) cum[i] = i > 0 ? cum[i - 1] : 0;
    }
    out.push({ date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, cum, coveredTo });
  }
  return out;
}

/** 单个指数近 want 个交易日的分钟累计成交额（腾讯 day/query）。 */
async function fetchQQMinuteDays(code, want) {
  const headers = { Referer: QQ_MINUTE_REFERER, 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' };
  const url = `${QQ_MINUTE_HOST}/appstock/app/day/query?code=${code}&days=${want}`;
  const data = await fetchJson(url, { timeoutMs: 8000, headers });
  const days = parseQQMinuteDays(data, code);
  if (!days.length) throw new Error(`指数 ${code} 无分钟成交额数据`);
  return days;
}

const INTRADAY_STALE_MS = 10 * 60_000;   // 分钟源取不到时，最多沿用多久以前的成功结果
const INTRADAY_BUDGET_MS = 10_000;       // 已有可沿用结果时单次刷新最多等待的时间，超时先返回旧结果，取数在后台继续
let lastIntraday = null;   // { value, at }：最近一次成功取到的分钟量能结果及其真实抓取时间
let inflight = null;       // 进行中的取数：多个调用方共享同一次请求，避免对数据源的重复请求

/**
 * 分钟量能（带兜底）：东财分钟源偶发超时或返回空数据（限流）。
 *  - 多个调用方同时请求时共享同一次取数；
 *  - 已有 10 分钟内的成功结果时，单次最多等 10 秒，取不到或超时就沿用该结果并标记 stale=true
 *    （结果里带有「截至」时刻，页面与 Agent 输出会注明「数据源暂未更新」），避免盘中的同期评估忽有忽无；
 *  - 没有可沿用结果（如刚启动）时等取数结束，失败则报错。
 */
export async function getMarketEnergyIntraday() {
  const task = inflight || (inflight = loadMarketEnergyIntraday()
    .then((v) => { lastIntraday = { value: v, at: Date.parse(v.fetchedAt) || Date.now() }; return v; })
    .finally(() => { inflight = null; }));
  const usable = () => (lastIntraday && Date.now() - lastIntraday.at <= INTRADAY_STALE_MS ? lastIntraday.value : null);
  if (!usable()) return task;
  // 已有可沿用结果：最多等 INTRADAY_BUDGET_MS，超时先返回旧结果（取数继续，完成后供下次使用）
  let timer;
  const budget = new Promise((r) => { timer = setTimeout(() => r(null), INTRADAY_BUDGET_MS); });
  try {
    const v = await Promise.race([task, budget]);
    if (v) return v;
    const old = usable();
    if (old) return { ...old, stale: true, staleError: `取数超过 ${INTRADAY_BUDGET_MS / 1000} 秒，暂未返回` };
    return task;
  } catch (e) {
    const old = usable();
    if (old) return { ...old, stale: true, staleError: String(e?.message || e) };
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 沪深两市近 5 个交易日的分钟成交额（腾讯分时，不含京市）→ 各交易日「开盘起截至每一分钟的累计成交额」（亿），
 * 并给出最新交易日与前一交易日（对比基准）同一时刻的对比。口径与日级量能一致：
 * 沪市=上证指数、深市=深证综指成交额之和。
 * 最新交易日已收盘且不在交易时段时缓存 5 分钟，其余缓存 1 分钟。
 * @returns {Promise<{
 *   days:number, latestDate:string, minutes:number[],
 *   series:{date:string,isLatest:boolean,cum:number[],total:number,coveredTo:number}[],
 *   compare:{asOf:number,asOfText:string,latestCum:number,prevDate:string,prevCum:number,diff:number,diffPct:number|null,status:string,
 *            prior:{date:string,cum:number|null}[]}|null,
 *   notes:string[], source:string, fetchedAt:string }>}
 */
async function loadMarketEnergyIntraday() {
  const key = 'energyIntraday';
  const hit = energyIntradayCache.get(key);
  if (hit !== undefined) return hit;
  // 腾讯分钟源偶发超时：取不到时隔 0.6 秒重试一次
  const pick = async (code) => {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 600));
      try { return await fetchQQMinuteDays(code, INTRADAY_DAYS + 1); } catch (e) { lastErr = e; }
    }
    throw lastErr;
  };
  const [shList, szList] = await Promise.all([pick(QQ_MINUTE_CODES.sh), pick(QQ_MINUTE_CODES.sz)]);
  const shBy = new Map(shList.map((d) => [d.date, d]));
  const szBy = new Map(szList.map((d) => [d.date, d]));
  const notes = ['分钟数据为沪市 + 深市成交额，不含京市（约少 1%）'];
  // 只取沪、深都有数据的最近 5 个交易日（最新交易日盘中只到当前分钟）
  const dates = [...shBy.keys()].filter((d) => szBy.has(d)).sort().slice(-INTRADAY_DAYS);
  if (!dates.length) throw new Error('分钟成交额数据不足');
  const minutes = SESSION_MINUTES;
  const series = dates.map((date, di) => {
    const a = shBy.get(date);
    const b = szBy.get(date);
    const cum = new Array(minutes.length);
    const coveredTo = Math.min(a.coveredTo, b.coveredTo);   // 最后一个已有成交数据的分钟下标
    for (let i = 0; i <= coveredTo; i++) cum[i] = round1(a.cum[i] + b.cum[i]);
    return { date, isLatest: di === dates.length - 1, cum, total: coveredTo >= 0 ? cum[coveredTo] : null, coveredTo };
  });
  // 同期对比：最新交易日截至其最后一个有数据的分钟，对比基准 = 前一交易日同一分钟的累计值
  const latest = series[series.length - 1];
  const prior = series.slice(0, -1);
  const prev = prior[prior.length - 1];
  const at = latest.coveredTo;
  const latestCum = at >= 0 ? latest.cum[at] : null;
  const prevCum = prev ? prev.cum[at] : null;
  const diffPct = prevCum > 0 ? round2(((latestCum - prevCum) / prevCum) * 100) : null;
  const compare = latestCum != null && prevCum != null ? {
    asOf: minutes[at],
    asOfText: minuteText(minutes[at]),
    latestCum,
    prevDate: prev.date,
    prevCum,
    diff: round1(latestCum - prevCum),
    diffPct,
    status: volumeStatus(diffPct),   // 同期评估：较前一交易日同期 ±10% 记为放量/缩量
    prior: prior.map((s) => ({ date: s.date, cum: s.cum[at] ?? null })),
  } : null;
  const value = {
    days: dates.length,
    latestDate: latest.date,
    minutes,
    series,
    compare,
    notes,
    source: 'tencent',
    fetchedAt: new Date().toISOString(),
  };
  const complete = latest.coveredTo >= minutes.length - 1;
  energyIntradayCache.set(key, value, complete && !nearTradingSession() ? 5 * 60_000 : 60_000);
  return value;
}

/**
 * 综合情绪评估（0-100）：
 *  - 量能分（40%）：档位 + 持续性（近3日均额 ≥1.5 万亿 视为持续）
 *  - 广度分（35%）：涨跌家数比
 *  - 涨停情绪（25%）：涨停/跌停家数比
 * intraday=true（盘中）：量能档位按近 5 日均额定（今日未收盘，不参与定档；series 只传已收盘交易日，或今日这一条标 partial:true）；
 * 实时量能另看 sameTimeDiffPct（今日累计较前一交易日同一时刻的 %），较昨日同期缩量 10% 以上同样打折。
 */
export function evaluateSentiment({ series = [], breadth = null, intraday = false, sameTimeDiffPct = null } = {}) {
  const totals = series.filter((r) => !r.partial).map((r) => r.total).filter((v) => v != null);
  const latest = totals[totals.length - 1] ?? null;
  const ma5 = totals.length >= 5 ? totals.slice(-5).reduce((a, b) => a + b, 0) / 5 : latest;
  const last3 = totals.slice(-3);
  const basis = intraday ? ma5 : latest;   // 定档依据金额：盘中=近 5 日日均，收盘后=最新交易日合计
  const zone = amountZone(basis);
  const sustained = last3.length === 3 && last3.every((v) => v >= 15_000);

  // 量能分：谨慎 20 / 过渡 55 / 参与 70 / （参与+持续=强力）85；跌破 5 日均额再打折
  let amountScore;
  if (zone.key === 'caution') amountScore = 20;
  else if (zone.key === 'neutral') amountScore = 55;
  else amountScore = sustained ? 85 : 70;
  // 较基准缩水 10% 以上再打折：收盘后的基准是 5 日均额，盘中的基准是前一交易日同一时刻的累计值
  const shrink = intraday
    ? (sameTimeDiffPct != null && sameTimeDiffPct <= -10)
    : (latest != null && ma5 != null && latest < ma5 * 0.9);
  if (shrink) amountScore = Math.max(10, amountScore - 15);

  // 广度分：涨跌比 0~1 映射 0~100
  const upDownRatio = breadth && breadth.up + breadth.down > 0 ? breadth.up / (breadth.up + breadth.down) : null;
  const breadthScore = upDownRatio == null ? null : Math.round(upDownRatio * 100);

  // 涨停情绪：涨停 vs 跌停（跌停为 0 时给 90 上限）
  let limitScore = null;
  if (breadth && breadth.limitUp != null && breadth.limitDown != null) {
    const lu = breadth.limitUp;
    const ld = breadth.limitDown;
    if (lu + ld === 0) limitScore = 50;
    else limitScore = Math.round((lu / (lu + ld)) * 100);
  }

  const parts = [[amountScore, 0.4], breadthScore != null ? [breadthScore, 0.35] : null, limitScore != null ? [limitScore, 0.25] : null].filter(Boolean);
  const score = Math.round(parts.reduce((a, [v, w]) => a + v * w, 0) / parts.reduce((a, [, w]) => a + w, 0));
  const label = score >= 80 ? '亢奋' : score >= 60 ? '活跃' : score >= 40 ? '中性' : score >= 20 ? '低迷' : '冰点';
  const zoneHint = zone.key === 'active'
    ? (sustained ? '1.5 万亿以上且能持续——强力做多区' : '1.5 万亿以上但不能持续——警惕短期头部')
    : zone.hint;

  return {
    score,
    label,
    zone: { ...zone, sustained, hint: zoneHint },
    parts: { amount: amountScore, breadth: breadthScore, limit: limitScore },
    intraday,
    latestAmount: basis != null ? Math.round(basis) : null,   // 定档依据金额（亿元）
    ma5Amount: ma5 != null ? Math.round(ma5) : null,
    vsMa5Pct: !intraday && latest != null && ma5 ? Math.round((latest / ma5 - 1) * 100) : null,
    sameTimeDiffPct: intraday ? sameTimeDiffPct : null,
    upDownRatio: upDownRatio != null ? Math.round(upDownRatio * 100) / 100 : null,
  };
}

/**
 * 量能序列。
 * @param {{days?: number}} opts days: 20/40/60，默认 20
 */
export async function getMarketEnergy({ days = 20 } = {}) {
  const n = [20, 40, 60].includes(Number(days)) ? Number(days) : 20;
  const key = `energy:${n}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const want = n + 6; // 多取几根用于计算 MA5 与"较前日"
  let results = await Promise.allSettled(
    Object.entries(SECIDS).map(async ([k, secid]) => [k, await indexBars(secid, want)]),
  );
  let map = new Map();
  for (const r of results) if (r.status === 'fulfilled') map.set(r.value[0], r.value[1]);
  if (!map.has('sh') || !map.has('sz')) {
    // 东财不可用：腾讯成交量近似回退（叠加腾讯广度+情绪），功能不中断
    const proxy = await energyFromQQ(n);
    // 盘中（最新交易日尚未收盘）：回退源同样不拿今日的累计值做全天对比；回退源无分钟数据，同期评估暂缺
    const live = proxy.series[proxy.series.length - 1];
    const livePartial = !!live && isPartialDay(live.date);
    const closedSeries = livePartial ? proxy.series.slice(0, -1) : proxy.series;
    if (livePartial) {
      const wt = closedSeries.map((r) => r.total).filter((v) => v != null);
      proxy.series = [...closedSeries, { ...live, delta: null, ma5: null, partial: true, asOfText: null }];
      proxy.stats = {
        ...proxy.stats,
        total: live.total,
        delta: null,
        ma5: closedSeries[closedSeries.length - 1]?.ma5 ?? null,
        rangeAvg: wt.length ? round1(wt.reduce((a, b) => a + b, 0) / wt.length) : null,
        rangeMax: wt.length ? round1(Math.max(...wt)) : null,
        rangeMin: wt.length ? round1(Math.min(...wt)) : null,
        vsMa5Pct: null,
        status: '-',
        intraday: true,
        asOfText: null,
        sameTime: null,
      };
      proxy.notes.status = '盘中：今日尚未收盘，全天对比收盘后给出；当前为回退数据源，暂无同期对比';
      proxy.total = wt.length;
    }
    try {
      proxy.breadth = await getBreadth();
      proxy.sentiment = evaluateSentiment({ series: closedSeries, breadth: proxy.breadth, intraday: livePartial });
      // 情绪的量能分基于近似金额，标注
      if (proxy.sentiment) proxy.sentiment.note = '量能分基于腾讯成交量近似口径';
    } catch { /* 广度也失败则纯量能代理 */ }
    proxy.cacheKeyNote = 'qq-proxy';
    return proxy;
  }

  // 以沪市交易日为基准对齐（深市同交易日历）
  const shBars = map.get('sh');
  const byDate = (k) => new Map((map.get(k) || []).map((b) => [b.date, b]));
  const szMap = byDate('sz'), bjMap = byDate('bj'), cybMap = byDate('cyb'), kcMap = byDate('kc');

  const all = shBars.map((b) => {
    const sz = szMap.get(b.date);
    const bj = bjMap.get(b.date);
    const cyb = cybMap.get(b.date);
    const kc = kcMap.get(b.date);
    const shAmt = b.amount;
    const szAmt = sz ? sz.amount : null;
    const bjAmt = bj ? bj.amount : null;
    const total = szAmt != null ? shAmt + szAmt + (bjAmt ?? 0) : null;
    return {
      date: b.date,
      sh: round1(shAmt),
      sz: round1(szAmt),
      bj: round1(bjAmt),
      total: round1(total),
      pctSh: round2(b.pct),
      pctCyb: cyb ? round2(cyb.pct) : null,
      pctKc: kc ? round2(kc.pct) : null,
    };
  });

  // 盘中（最新交易日尚未收盘）：日 K 上今日这一根只是「截至当前时刻的累计值」，不能与全天口径比较。
  // 较前日、5 日均额对比、区间统计与量能档位只按已收盘交易日计算；
  // 实时量能改用「今日累计 vs 昨日同一时刻的累计值」（分钟数据）评估，全天对比待收盘后给出。
  const partial = isPartialDay(all[all.length - 1].date);
  let sameTime = null;
  if (partial) {
    try {
      const intra = await getMarketEnergyIntraday();
      const cmp = intra.latestDate === all[all.length - 1].date ? intra.compare : null;
      if (cmp) sameTime = {
        asOfText: cmp.asOfText, latestCum: cmp.latestCum, prevDate: cmp.prevDate, prevCum: cmp.prevCum,
        diff: cmp.diff, diffPct: cmp.diffPct, status: volumeStatus(cmp.diffPct),
        ...(intra.stale ? { stale: true } : {}),
      };
    } catch { /* 同期数据取不到时只是缺实时评估，不影响日级主数据 */ }
  }
  const totals = all.map((r) => r.total).filter((v) => v != null);
  const ma5All = rollingMean(all.map((r) => r.total), 5);
  const series = all.slice(-n).map((r, i) => {
    const idx = all.length - n + i;
    const prev = idx > 0 ? all[idx - 1].total : null;
    // 盘中的今日：较前日与 5 日均额没有意义，置空并标记 partial（页面画成半透明柱，不计入 MA5）
    const live = partial && idx === all.length - 1;
    return {
      ...r,
      delta: !live && r.total != null && prev != null ? round1(r.total - prev) : null,
      ma5: !live && ma5All[idx] != null ? round1(ma5All[idx]) : null,
      ...(live ? { partial: true, asOfText: sameTime?.asOfText ?? null } : {}),
    };
  });

  const latest = all[all.length - 1];
  const lastTotal = latest.total;
  // 盘中的「5 日均额」= 最近 5 个已收盘交易日的均值（不含今日）
  const ma5 = partial ? (rollingMean(all.slice(0, -1).map((r) => r.total), 5).pop() ?? null) : ma5All[ma5All.length - 1];
  const prevTotal = all.length > 1 ? all[all.length - 2].total : null;
  const windowTotals = (partial ? series.slice(0, -1) : series).map((r) => r.total).filter((v) => v != null);
  const vsMa5 = !partial && lastTotal != null && ma5 ? round2((lastTotal / ma5 - 1) * 100) : null;
  // 盘中的量能状态 = 同期评估（今日累计较昨日同一时刻）；收盘后 = 全天合计较 5 日均额
  const status = partial ? (sameTime ? sameTime.status : '-') : volumeStatus(vsMa5);

  const value = {
    days: n,
    series,
    stats: {
      date: latest.date,
      total: round1(lastTotal),
      delta: !partial && lastTotal != null && prevTotal != null ? round1(lastTotal - prevTotal) : null,   // 盘中今日未收盘，较前日无意义
      ma5: ma5 != null ? round1(ma5) : null,
      rangeAvg: windowTotals.length ? round1(windowTotals.reduce((a, b) => a + b, 0) / windowTotals.length) : null,
      rangeMax: windowTotals.length ? round1(Math.max(...windowTotals)) : null,
      rangeMin: windowTotals.length ? round1(Math.min(...windowTotals)) : null,
      pctSh: latest.pctSh,
      pctCyb: latest.pctCyb,
      pctKc: latest.pctKc,
      vsMa5Pct: vsMa5,
      status,
      // 盘中：total 为今日截至 asOfText 的累计值；sameTime 为「今日累计 vs 昨日同一时刻」的对比
      ...(partial ? { intraday: true, asOfText: sameTime?.asOfText ?? null, sameTime } : {}),
    },
    // 口径说明：北交所无全市场指数，京市取北证50成分股成交额（通常占北交所成交额一半以上）
    notes: {
      sh: '上证指数成交额（沪市全市场）',
      sz: '深证综指成交额（深市全市场）',
      bj: '北证50成交额（京市口径，北交所无全市场指数）',
      total: '沪市 + 深市 + 京市',
      status: partial
        ? (sameTime
          ? `盘中：今日尚未收盘，量能状态按「今日累计成交额 ÷ 昨日（${sameTime.prevDate}）同一时刻的累计成交额 − 1」判定，±10% 记为放量/缩量；5 日均额、区间统计与量能档位只按已收盘交易日计算`
          : '盘中：今日尚未收盘，全天对比收盘后给出；同期数据暂缺')
        : `最新交易日合计较 5 日均额 ${vsMa5 == null ? '-' : (vsMa5 >= 0 ? '+' : '') + vsMa5 + '%'}，±10% 记为放量/缩量`,
    },
    total: partial ? all.slice(0, -1).filter((r) => r.total != null).length : totals.length,
    source: 'eastmoney',
    fetchedAt: new Date().toISOString(),
  };
  // 广度与情绪（独立数据源，失败不阻塞量能主数据）
  let breadth = null;
  let sentiment = null;
  try {
    breadth = await getBreadth();
    sentiment = evaluateSentiment({
      series: partial ? all.slice(0, -1) : all,   // 盘中：今日未收盘，不参与定档
      breadth,
      intraday: partial,
      sameTimeDiffPct: partial ? sameTime?.diffPct ?? null : null,
    });
  } catch { /* 东财 clist 被限流时仍返回量能主数据 */ }
  if (breadth) value.breadth = breadth;
  if (sentiment) value.sentiment = sentiment;

  cache.set(key, value, partial ? 60_000 : CLOSED_TTL_MS);   // 盘中的实时状态需与分钟量能同步刷新
  return value;
}
