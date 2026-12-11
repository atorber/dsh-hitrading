// HTTP 封装：超时、请求头、GBK 解码。纯 Node fetch，无第三方依赖。
//
// 统一出口（所有行情与历史数据请求都经过这里），用于避免触发数据源限流：
//   1. 按数据源控制请求间隔与并发数，突发的大量请求自动排队；
//   2. 同一地址的并发请求合并为一次，1 秒内的重复请求直接复用上次结果；
//   3. 失败后自动放慢，短时间内连续失败则进入冷却（期间不再请求该数据源）；
//   4. 取不到新数据时，按调用方指定的时长沿用最近一次成功结果。
import { TextDecoder } from 'node:util';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

/**
 * 各数据源的节奏：相邻两次请求的最小间隔（毫秒）与最大并发。
 * 限流按「数据源整体」计算（同一家的多个域名共用一个额度），键为数据源名或域名。
 */
const RULES = {
  default: { minGapMs: 250, maxConcurrent: 3 },
  // 东财：日K、分时、列表都在这里，也是全市场扫描的突发来源，节奏放慢
  eastmoney: { minGapMs: 150, maxConcurrent: 4 },
  // 腾讯行情支持批量、容忍度高；竞价快照一次要取几十批
  tencent: { minGapMs: 80, maxConcurrent: 6 },
  sina: { minGapMs: 200, maxConcurrent: 3 },
  // 新浪日K：自选股 T-n 涨跌幅要逐只取收盘价（自选较多时一次有上千个请求），单独放宽节奏
  'sina-kline': { minGapMs: 60, maxConcurrent: 6 },
};
const FAMILY_OF = (host) => (/eastmoney\.com$/.test(host) ? 'eastmoney'
  : /gtimg\.cn$|qq\.com$/.test(host) ? 'tencent'
    : host === 'quotes.sina.cn' ? 'sina-kline'
      : /sina/.test(host) ? 'sina' : host);
const MAX_GAP_MS = 2000;          // 放慢后的最大间隔
const FAIL_WINDOW_MS = 30_000;    // 统计失败的时间窗口
const FAILS_TO_COOLDOWN = 3;      // 窗口内失败这么多次就冷却
const COOLDOWN_BASE_MS = 15_000;  // 首次冷却时长，连续冷却翻倍
const COOLDOWN_MAX_MS = 120_000;
const DEFAULT_CACHE_MS = 1000;    // 1 秒内的重复请求直接复用
const STALE_MAX_ENTRIES = 400;    // 最多保留多少个地址的最近成功结果

/** 数据源的运行状态（键为数据源名）。 */
const sources = new Map();
/** 进行中的请求：同一地址合并。 */
const inflight = new Map();
/** 最近一次成功结果（地址 → {text, at}），用于复用与失败时沿用。 */
const lastOk = new Map();
/** 统计（按数据源）。 */
const stats = new Map();

class HttpError extends Error {}

function sourceState(family) {
  let s = sources.get(family);
  if (!s) {
    s = { family, rule: RULES[family] || RULES.default, queue: [], active: 0, lastStartAt: 0, gapMs: 0, fails: [], cooldownUntil: 0, cooldowns: 0, timer: null };
    s.gapMs = s.rule.minGapMs;
    sources.set(family, s);
  }
  return s;
}

function familyStats(family) {
  let s = stats.get(family);
  if (!s) {
    s = { requests: 0, ok: 0, failed: 0, merged: 0, cacheHits: 0, staleServed: 0, rejected: 0, cooldowns: 0, queuedPeak: 0 };
    stats.set(family, s);
  }
  return s;
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return 'unknown'; }
}

/** 排队等待：有并发名额、不在冷却、且距上次请求够久才放行。 */
function acquire(state) {
  return new Promise((resolve) => {
    state.queue.push(resolve);
    familyStats(state.family).queuedPeak = Math.max(familyStats(state.family).queuedPeak, state.queue.length);
    pump(state);
  });
}

function pump(state) {
  if (state.timer) return; // 已有定时器在等待间隔
  if (!state.queue.length) return;
  if (state.cooldownUntil > Date.now()) return; // 冷却结束时由 wake() 重新调度
  if (state.active >= state.rule.maxConcurrent) return;
  const wait = state.lastStartAt + state.gapMs - Date.now();
  if (wait > 0) {
    state.timer = setTimeout(() => { state.timer = null; pump(state); }, wait);
    return;
  }
  state.queue.shift()();
  state.active += 1;
  state.lastStartAt = Date.now();
}

function release(state) {
  state.active -= 1;
  pump(state);
}

/** 冷却中的数据源：到期后唤醒排队中的请求（每 250ms 检查一次）。 */
let wakeTimer = null;
function scheduleWake() {
  if (wakeTimer) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    let pending = false;
    for (const s of sources.values()) {
      if (s.cooldownUntil <= Date.now()) pump(s);
      else pending = true;
    }
    if (pending) scheduleWake();
  }, 250);
}

function recordOk(state) {
  const f = familyStats(state.family);
  f.ok += 1;
  state.fails = state.fails.filter((t) => Date.now() - t < FAIL_WINDOW_MS);
  // 持续正常时逐步恢复默认节奏；连续 10 次成功后清零冷却次数
  state.gapMs = Math.max(state.rule.minGapMs, Math.round(state.gapMs / 1.2));
  if (f.ok % 10 === 0 && state.cooldownUntil < Date.now()) state.cooldowns = 0;
}

function recordFail(state) {
  const f = familyStats(state.family);
  f.failed += 1;
  const now = Date.now();
  state.fails = state.fails.filter((t) => now - t < FAIL_WINDOW_MS);
  state.fails.push(now);
  state.gapMs = Math.min(MAX_GAP_MS, Math.round(state.gapMs * 1.5));
  if (state.fails.length >= FAILS_TO_COOLDOWN) {
    if (state.cooldownUntil < now) {
      state.cooldowns += 1;
      f.cooldowns += 1;
    }
    state.cooldownUntil = now + Math.min(COOLDOWN_MAX_MS, COOLDOWN_BASE_MS * 2 ** (state.cooldowns - 1));
    state.fails = [];
    scheduleWake();
  }
}

/** 冷却中：最多等一小会儿，仍不放开则报错（错误码 RATE_LIMITED），由调用方决定是否沿用旧数据。 */
async function admit(state) {
  const remaining = state.cooldownUntil - Date.now();
  if (remaining <= 0) return;
  await new Promise((r) => setTimeout(r, Math.min(remaining, 1500) + 5));
  if (state.cooldownUntil <= Date.now()) return;
  familyStats(state.family).rejected += 1;
  const err = new Error(`数据源 ${state.family} 请求过于频繁，正在冷却（约 ${Math.ceil((state.cooldownUntil - Date.now()) / 1000)} 秒后恢复）`);
  err.code = 'RATE_LIMITED';
  throw err;
}

/** 实际发起一次请求（已获得名额）。成功则记录最近结果，失败计入退避。 */
async function perform(url, init, state, opts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout ${opts.timeoutMs}ms: ${url}`)), opts.timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new HttpError(`HTTP ${res.status} for ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const text = new TextDecoder(opts.decode === 'gbk' ? 'gb18030' : 'utf-8').decode(buf);
    recordOk(state);
    if (opts.keep) {
      if (lastOk.size >= STALE_MAX_ENTRIES) lastOk.delete(lastOk.keys().next().value);
      lastOk.set(url, { text, at: Date.now() });
    }
    return text;
  } catch (e) {
    recordFail(state);
    throw e;
  } finally {
    clearTimeout(timer);
    release(state);
  }
}

/**
 * 抓取文本，可选 GBK 解码。
 * @param {string} url
 * @param {{headers?: Record<string,string>, timeoutMs?: number, decode?: 'utf-8'|'gbk',
 *          cacheMs?: number, staleMs?: number, onStale?: (ageMs:number)=>void}} opts
 *   cacheMs：这段时间内重复请求同一地址直接返回上次结果（默认 1 秒）；
 *   staleMs：请求失败时，只要上次的成功结果不超过这个时长就沿用，并调用 onStale(距今毫秒数)。
 * @returns {Promise<string>}
 */
export async function fetchText(url, { headers = {}, timeoutMs = 10000, decode = 'utf-8', cacheMs = DEFAULT_CACHE_MS, staleMs = 0, onStale } = {}) {
  const state = sourceState(FAMILY_OF(hostOf(url)));
  const fam = familyStats(state.family);

  // 1) 刚取过的直接复用
  const prev = lastOk.get(url);
  if (cacheMs > 0 && prev && Date.now() - prev.at < cacheMs) {
    fam.cacheHits += 1;
    return prev.text;
  }

  // 2) 进行中的同一请求合并
  const running = inflight.get(url);
  if (running) {
    fam.merged += 1;
    return running;
  }

  /** 取不到新数据时沿用最近一次成功结果；没有可沿用的才抛出原错误。 */
  const staleOrThrow = (e) => {
    if (staleMs > 0) {
      const last = lastOk.get(url);
      if (last && Date.now() - last.at < staleMs) {
        fam.staleServed += 1;
        onStale?.(Date.now() - last.at);
        return last.text;
      }
    }
    throw e;
  };

  // 3) 排队取数（同步登记，后续同一请求在完成前都会合并到这一次）
  const job = (async () => {
    await admit(state);
    fam.requests += 1;
    await acquire(state);
    return perform(url, { headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*', ...headers } }, state, { timeoutMs, decode, keep: true });
  })()
    .catch(staleOrThrow)
    .finally(() => { if (inflight.get(url) === job) inflight.delete(url); });
  inflight.set(url, job);
  return job;
}

/**
 * 抓取 JSON（假定响应为 UTF-8 JSON）。
 * 新浪系接口可能带 jsonp 包裹，剥掉 var _= 与尾部分号。
 * 沿用旧结果时调用 onStale(距今毫秒数)（结果对象上另有不可枚举的 staleAgeMs 属性）。
 */
export async function fetchJson(url, { headers = {}, timeoutMs = 10000, cacheMs = DEFAULT_CACHE_MS, staleMs = 0, onStale } = {}) {
  let stale = null;
  const text = await fetchText(url, { headers, timeoutMs, decode: 'utf-8', cacheMs, staleMs, onStale: (age) => { stale = age; } });
  const cleaned = text.replace(/^[^{]*\(/, '').replace(/\);?\s*$/, '');
  const value = JSON.parse(cleaned);
  if (stale != null) {
    // 在结果上打标记（不可枚举，不影响序列化），调用方可据此提示「数据源暂未更新」
    try { Object.defineProperty(value, 'staleAgeMs', { value: stale, enumerable: false, configurable: true }); } catch { /* 非对象无法标记 */ }
    onStale?.(stale);
  }
  return value;
}

/** 各数据源的请求统计（进程启动以来），供诊断限流情况。 */
export function netStats() {
  const families = {};
  for (const [family, s] of stats) families[family] = { ...s };
  const cooling = [];
  for (const s of sources.values()) {
    if (s.cooldownUntil > Date.now()) cooling.push({ source: s.family, seconds: Math.ceil((s.cooldownUntil - Date.now()) / 1000) });
  }
  return { families, cooling };
}

/** 清空统计与限流状态（测试与诊断用）。 */
export function netReset() {
  stats.clear();
  lastOk.clear();
  clearTimeout(wakeTimer);
  wakeTimer = null;
  for (const s of sources.values()) {
    clearTimeout(s.timer);
    s.timer = null;
    s.fails = [];
    s.cooldownUntil = 0;
    s.cooldowns = 0;
    s.gapMs = s.rule.minGapMs;
  }
}
