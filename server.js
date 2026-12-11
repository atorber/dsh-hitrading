#!/usr/bin/env node
// HiTrading 独立本地 HTTP 服务：任何本机程序（Python/R/脚本）都可调用的 A股接口。
// 与 Harness GUI 共享同一份 SQLite 存储（自选/持仓/预警）。
// 启动：node server.js   配置：HITRADING_PORT / HITRADING_TOKEN / HITRADING_DB
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { getWeibos } from './lib/weibo.js';
import { runOp, captureDailyPnlAuto, captureIntradayPnl } from './lib/ops.js';
import { captureAuctionSnapshot } from './lib/auction.js';
import { openStore, defaultDbPath } from './lib/db.js';
import { netStats } from './lib/http.js';
import { PKG_NAME, VERSION, REPO_URL, DOCS_URL } from './lib/version.js';

const SKILL_PATH = new URL('./skills/hitrading/SKILL.md', import.meta.url);

const PORT = Number(process.env.HITRADING_PORT || 8099);
const HOST = process.env.HITRADING_HOST || '127.0.0.1';
const TOKEN = process.env.HITRADING_TOKEN || '';
const DB_PATH = process.env.HITRADING_DB || defaultDbPath();

const store = openStore(DB_PATH);
const tables = {
  watchlist: store.table('watchlist'),
  positions: store.table('positions'),
  alerts: store.table('alerts'),
  powerful: store.table('powerful'),
  weibo: store.table('weibo'),
  cash: store.table('cash'),     // 模拟仓现金账户
  trades: store.table('trades'), // 模拟仓成交流水
  auction: store.table('auction'), // 盘前竞价 9:25 定格快照
  daily: store.table('daily'), // 模拟仓每日盈亏记录（按北京时间日期）
  intraday: store.table('intraday'), // 模拟仓盘中每分钟盈亏采样（key=日期:hhmm）
  sync: store.table('sync'),   // S3 数据同步配置与状态
  kbars: store.table('kbars'), // 日K收盘价的当天缓存（T-n 涨跌幅用，减少对数据源的重复请求）
};

const json = (res, status, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(body);
};

function coerce(value) {
  if (value === '' || value == null) return undefined;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return json(res, 204, {});

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    // 鉴权（可选）
    if (TOKEN) {
      const auth = req.headers['authorization'] || '';
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const supplied = bearer || url.searchParams.get('token');
      if (supplied !== TOKEN) return json(res, 401, { ok: false, error: 'unauthorized' });
    }

    if (url.pathname === '/health') {
      return json(res, 200, {
        ok: true,
        value: { service: 'hitrading', name: PKG_NAME, version: VERSION, repo: REPO_URL, docs: DOCS_URL, time: new Date().toISOString() },
      });
    }

    // 各数据源的请求统计（请求数、合并次数、冷却次数等），用于确认限流优化效果
    if (url.pathname === '/net') {
      return json(res, 200, { ok: true, value: netStats() });
    }

    // 其他 Agent 可直接拉取 SKILL.md 安装
    if (url.pathname === '/skill.md' || url.pathname === '/skill') {
      const md = await readFile(SKILL_PATH, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      return res.end(md);
    }

    let op;
    let args = {};
    if (req.method === 'POST' && (url.pathname === '/' || url.pathname === '/api')) {
      const body = await readBody(req);
      op = body.op;
      args = body.args ?? {};
    } else if (url.pathname === '/api' || url.pathname === '/') {
      for (const [k, v] of url.searchParams.entries()) {
        if (k === 'op') continue;
        const cv = coerce(v);
        args[k] = cv;
      }
      op = url.searchParams.get('op');
      // symbols 必须始终是数组：单个纯数字代码会被上面的 coerce 变成 number
      if (op && args.symbols !== undefined && !Array.isArray(args.symbols)) {
        args.symbols = String(args.symbols).split(',').filter(Boolean);
      }
    } else {
      return json(res, 404, { ok: false, error: 'not found: use /api?op=<op>&... or POST /api {op, args}' });
    }

    if (!op) return json(res, 400, { ok: false, error: 'missing op' });

    // 微博提取依赖 Harness 的模型通道，独立服务不可用
    if (op === 'weibo.extract') {
      return json(res, 400, { ok: false, error: '微博提取需要使用 Harness 内的面板或 Agent 工具（独立服务没有模型通道）' });
    }
    // weibo 列表附带提取标记
    if (op === 'weibo') return json(res, 200, { ok: true, value: await getWeibos(args, tables) });

    const value = await runOp(op, args, tables);
    return json(res, 200, { ok: true, value });
  } catch (e) {
    return json(res, 400, { ok: false, error: e?.message || String(e) });
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[HiTrading] 端口 ${PORT} 已被占用（服务可能已在运行），本进程退出。`);
    process.exit(0);
  }
  throw err;
});

// 盘前竞价 9:25 定格采集：与 Harness 插件内的定时器共用 captureAuctionSnapshot，
// 由 SQLite 唯一键 `auction:<date>` 保证双进程同时触发时只写一份。
const bjNow = () => new Date(Date.now() + (8 * 60 + new Date().getTimezoneOffset()) * 60_000);
const auctionTimer = setInterval(() => {
  const d = bjNow();
  if (d.getDay() === 0 || d.getDay() === 6) return;
  const m = d.getHours() * 60 + d.getMinutes();
  if (m < 9 * 60 + 25 || m > 9 * 60 + 30) return;
  void captureAuctionSnapshot(tables).then((r) => {
    if (r.ok) console.log(`[HiTrading] 盘前竞价 9:25 定格快照已保存：${r.date}（${r.count} 只）`);
    else if (r.reason !== 'exists' && r.reason !== 'inflight' && r.reason !== 'not-trading-day') {
      console.warn(`[HiTrading] 盘前竞价快照采集失败：${r.reason}`);
    }
  }).catch(() => {});
}, 60_000);
auctionTimer.unref();

// 模拟仓每日盈亏：交易日 15:00 后每 60s 检查一次，当日无记录则自动记录（不覆盖手动记录）
const dailyPnlTimer = setInterval(() => {
  const d = bjNow();
  if (d.getDay() === 0 || d.getDay() === 6) return;
  if (d.getHours() * 60 + d.getMinutes() < 15 * 60) return;
  void captureDailyPnlAuto(tables).then((r) => {
    if (r.ok) console.log(`[HiTrading] 模拟仓每日盈亏已记录：${r.record.date} 当日盈亏 ${r.record.totalDayPnl}（总资产 ${r.record.totalAssets}）`);
  }).catch(() => {});
}, 60_000);
dailyPnlTimer.unref();

// 模拟仓盘中盈亏采样：交易日 9:25–11:30、13:00–15:00（闭区间）每 60s 检查，按分钟幂等落盘（午休 11:31–12:59 不采样）
const intradayTimer = setInterval(() => {
  const d = bjNow();
  if (d.getDay() === 0 || d.getDay() === 6) return;
  const m = d.getHours() * 60 + d.getMinutes();
  if (m < 9 * 60 + 25 || m > 15 * 60) return;
  if (m > 11 * 60 + 30 && m < 13 * 60) return; // 午休（11:31–12:59）不采样，保留 11:30
  void captureIntradayPnl(tables).then((r) => {
    if (r.ok) console.log(`[HiTrading] 模拟仓盘中盈亏采样：${r.point.date} ${r.point.t} 当日盈亏 ${r.point.totalDayPnl}`);
  }).catch(() => {});
}, 60_000);
intradayTimer.unref();

// 由 Harness 插件 spawn 时，父插件退出/卸载导致父进程消失，本服务应随之退出（避免成孤儿占端口）
const parentPid = Number(process.env.HITRADING_PARENT_PID || 0);
if (parentPid > 0) {
  const watcher = setInterval(() => {
    try {
      process.kill(parentPid, 0); // 信号 0 仅探测进程是否存在
    } catch {
      process.exit(0);
    }
  }, 5000);
  watcher.unref();
}

server.listen(PORT, HOST, () => {
  console.log(`[HiTrading] v${VERSION} 本地 HTTP 服务已启动：http://${HOST}:${PORT}`);
  console.log(`[HiTrading] 示例：curl -s "http://${HOST}:${PORT}/api?op=quote&symbols=600519,000001"`);
  console.log(`[HiTrading] 存储：${DB_PATH}${TOKEN ? '（token 鉴权已启用）' : ''}`);
  // 预热：启动 5 秒后在后台取一遍自选股的日K收盘（当天首次约 3 分钟，之后当天内直接复用），
  // 页面打开时不必等这些请求；失败不影响服务
  setTimeout(() => {
    runOp('watchlist.list', {}, tables).catch(() => {});
  }, 5000).unref();
});
