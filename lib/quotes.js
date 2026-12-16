// 实时行情：腾讯主源，新浪兜底。统一输出结构。
// 按个股缓存：模拟仓、自选、强势股等页面同时请求行情时只补取缺少的个股，
// 数据源限流取不到新数据时沿用最近一次结果（返回值带 stale: true）。
import { fetchText } from './http.js';

const TENCENT_REFERER = 'https://finance.qq.com/';
const SINA_REFERER = 'https://finance.sina.com.cn/';

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 北京时间（不依赖宿主时区）。 */
function bjNow() {
  return new Date(Date.now() + 8 * 3600_000);
}

/** 行情缓存有效期：交易时段 8 秒，其余时间 5 分钟（收盘后行情不再变化）。 */
function quoteTtl() {
 const d = bjNow();
 const day = d.getUTCDay();
 if (day === 0 || day === 6) return 5 * 60_000;
 const m = d.getUTCHours() * 60 + d.getUTCMinutes();
 const trading = (m >= 9 * 60 + 10 && m <= 11 * 60 + 32) || (m >= 13 * 60 && m <= 15 * 60 + 5);
 return trading ? 8_000 : 5 * 60_000;
}

/** 个股行情缓存：code → {quote|null, at}（null 表示该股暂无行情，短期不再重复补取）。 */
const quoteCache = new Map();
const NEG_TTL = 30_000;
const QUOTE_STALE_MS = 10 * 60_000; // 取不到新数据时，最多沿用多久以前的结果
// 腾讯/新浪批量接口把全部代码拼在 URL 的查询串里，自选上千只时会超长（HTTP 414），按批拆分。
const BATCH_SIZE = 80;
/** 进行中的批量取数：后来的调用方等它完成后再补取仍缺少的个股，避免各取各的。 */
let batchInflight = null;

/** 单个分块取数（腾讯 → 新浪补缺），结果写入个股缓存。 */
async function fetchChunk(symbols) {
  const text = await fetchText(`https://qt.gtimg.cn/q=${symbols.map((s) => s.tencent).join(',')}`, {
    headers: { Referer: TENCENT_REFERER },
    decode: 'gbk',
    timeoutMs: 8000,
  });
  const got = text.split(';').map((s) => parseTencent(s.trim())).filter(Boolean);
  const gotCodes = new Set(got.map((q) => q.code));
  for (const q of got) quoteCache.set(q.code, { quote: q, at: Date.now() });

  const missing = symbols.filter((s) => !gotCodes.has(s.code));
  if (!missing.length) return;
  const sinaText = await fetchText(`https://hq.sinajs.cn/list=${missing.map((s) => s.sina).join(',')}`, {
    headers: { Referer: SINA_REFERER },
    decode: 'gbk',
    timeoutMs: 8000,
  });
  const byCode = new Map(sinaText.split('\n').map((s) => parseSina(s.trim())).filter(Boolean).map((q) => [q.code, q]));
  const now = Date.now();
  for (const s of missing) quoteCache.set(s.code, { quote: byCode.get(s.code) || null, at: now });
}

/** 等全部分块完成，避免某一批失败时丢掉其他批次或重复发起请求。 */
async function fetchBatch(symbols) {
  const chunks = [];
  for (let i = 0; i < symbols.length; i += BATCH_SIZE) chunks.push(fetchChunk(symbols.slice(i, i + BATCH_SIZE)));
  const results = await Promise.allSettled(chunks);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}

/** 解析腾讯 quote 行为统一结构。 */
function parseTencent(line) {
  const m = line.match(/v_(\w+)="(.*)"/);
  if (!m) return null;
  const p = m[2].split('~');
  if (p.length < 40) return null;
  const price = num(p[3]);
  const prevClose = num(p[4]);
  const change = num(p[31]);
  const pct = num(p[32]);
  return {
    code: p[2],
    name: p[1],
    price,
    prevClose,
    open: num(p[5]),
    high: num(p[33]),
    low: num(p[34]),
    volume: num(p[36]), // 手
    amount: num(p[37]), // 万元
    change,
    pctChange: pct,
    turnover: num(p[38]), // 换手率 %
    pe: num(p[39]), // TTM
    pb: num(p[46]),
    totalMcap: num(p[45]), // 亿元
    floatMcap: num(p[44]), // 亿元
    amplitude: num(p[43]), // 振幅 %
    limitUp: num(p[47]),
    limitDown: num(p[48]),
    time: p[30],
    source: 'tencent',
  };
}

/** 解析新浪 quote 行（兜底，字段较少）。 */
function parseSina(line) {
  const m = line.match(/hq_str_(\w+)="(.*)"/);
  if (!m) return null;
  const p = m[2].split(',');
  if (p.length < 10 || !p[0]) return null;
  const price = num(p[3]);
  const prevClose = num(p[2]);
  const change = price != null && prevClose != null ? +(price - prevClose).toFixed(4) : null;
  const pct = change != null && prevClose ? +((change / prevClose) * 100).toFixed(2) : null;
  return {
    code: m[1].replace(/^(sh|sz|bj)/, ''),
    name: p[0],
    price,
    prevClose,
    open: num(p[1]),
    high: num(p[4]),
    low: num(p[5]),
    volume: num(p[8]) != null ? Math.round(num(p[8]) / 100) : null, // 股→手
    amount: num(p[9]) != null ? +(num(p[9]) / 10000).toFixed(2) : null, // 元→万元
    change,
    pctChange: pct,
    turnover: null,
    pe: null,
    pb: null,
    totalMcap: null,
    floatMcap: null,
    amplitude: null,
    limitUp: null,
    limitDown: null,
    time: `${p[p.length - 3] || ''}${p[p.length - 2] || ''}`,
    source: 'sina',
  };
}

/**
 * 批量实时行情。symbols 为 A股代码数组（见 lib/symbol.js 规范化结果）。
 * 缓存内有效的个股直接返回；其余分块批量请求。
 * @param {Array<{tencent:string, sina:string, code:string}>} symbols
 * @returns {Promise<{quotes:Array, source:string, stale?:true}>} stale 为 true 表示部分行情因数据源限流沿用了旧值
 */
export async function getQuotes(symbols) {
  const ttl = quoteTtl();
  const out = new Map();
  let missing = [];
  const collect = () => {
    missing = [];
    for (const s of symbols) {
      if (out.has(s.code)) continue;
      const hit = quoteCache.get(s.code);
      if (hit && hit.quote && Date.now() - hit.at < ttl) out.set(s.code, hit.quote);
      else if (hit && !hit.quote && Date.now() - hit.at < NEG_TTL) continue; // 暂无行情的个股短期不重复取
      else missing.push(s);
    }
  };
  collect();

  let stale = false;
  // 最多两轮：第一轮并入进行中的批量请求，第二轮补取仍然缺少的个股
  for (let round = 0; missing.length && round < 2; round++) {
    const running = batchInflight;
    if (running) {
      await running.catch(() => {});
      collect();
      if (!missing.length) break;
    }
    const job = fetchBatch(missing.slice());
    batchInflight = job;
    try {
      await job;
    } catch {
      collect();
      // 取不到新数据：沿用最近一次成功结果（限 10 分钟内），并标记 stale
      for (const s of missing) {
        const hit = quoteCache.get(s.code);
        if (hit && hit.quote && Date.now() - hit.at < QUOTE_STALE_MS) {
          out.set(s.code, hit.quote);
          stale = true;
        }
      }
      break;
    } finally {
      if (batchInflight === job) batchInflight = null;
    }
    collect();
  }

  const quotes = symbols.map((s) => out.get(s.code)).filter(Boolean);
  return {
    quotes,
    source: quotes.some((q) => q.source === 'tencent') ? 'tencent(+sina)' : 'sina',
    ...(stale ? { stale: true } : {}),
  };
}
