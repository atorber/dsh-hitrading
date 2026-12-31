import { defineTool } from '@deepseek-ai/dsh-tools';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeSymbols } from './lib/symbol.js';
import { getQuotes } from './lib/quotes.js';
import { openStore } from './lib/db.js';
import { getWeibos, extractStocksFromWeibos, weiboExtractStats } from './lib/weibo.js';
import { runOp, strategies, TIERS, DOMAINS, PCT_N, captureDailyPnlAuto, captureIntradayPnl, bjStamp } from './lib/ops.js';
import { captureAuctionSnapshot } from './lib/auction.js';
import { VERSION } from './lib/version.js';

const SKILL_PATH = new URL('./skills/hitrading/SKILL.md', import.meta.url);
/** 独立 HTTP 服务脚本的绝对路径（与插件同目录）。 */
const SERVER_PATH = fileURLToPath(new URL('./server.js', import.meta.url));

/** Host 服务依赖。 */
export const inject = ['tools', 'systemPrompt', 'std:timer', 'connection', 'llm'];

const DISCLAIMER =
  'HiTrading 提供的 A股行情、指标、选股与分析结果仅供研究参考，不构成任何投资建议。' +
  '数据来自公开免费接口，可能存在延迟或误差；请自行核实并独立决策，投资有风险。';

const errMsg = (e) => (e && e.message ? e.message : String(e));

function toTable(rows, cols) {
  const head = `| ${cols.map((c) => c.label).join(' | ')} |`;
  const sep = `| ${cols.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${cols.map((c) => c.render(r)).join(' | ')} |`).join('\n');
  return `${head}\n${sep}\n${body}`;
}

// ---------- render helpers ----------
function renderQuotes(v) {
  if (v.error) return `HiTrading 行情查询失败：${v.error}`;
  if (!v.quotes?.length) return '未查询到行情。';
  const cols = [
    { label: '代码', render: (r) => r.code }, { label: '名称', render: (r) => r.name },
    { label: '现价', render: (r) => r.price }, { label: '最新涨跌幅%', render: (r) => r.pctChange },
    { label: '市盈率', render: (r) => r.pe }, { label: '市净率', render: (r) => r.pb },
    { label: '总市值(亿)', render: (r) => r.totalMcap }, { label: '换手率%', render: (r) => r.turnover },
  ];
  return `${toTable(v.quotes, cols)}\n数据源：${v.source}，北京时间。`;
}

function renderKline(v) {
  if (v.error) return `HiTrading K线查询失败：${v.error}`;
  if (!v.bars?.length) return '未查询到 K线数据。';
  const bars = v.bars.slice(-60);
  const cols = [
    { label: '日期', render: (r) => r.date }, { label: '开', render: (r) => r.open },
    { label: '高', render: (r) => r.high }, { label: '低', render: (r) => r.low },
    { label: '收', render: (r) => r.close }, { label: '成交量(股)', render: (r) => r.volume },
  ];
  return `${v.symbol} ${v.period} K线（显示最近 ${bars.length} 条，共 ${v.bars.length} 条）：\n${toTable(bars, cols)}`;
}

function renderAnalysis(v) {
  if (v.error) return `HiTrading 个股分析失败：${v.error}`;
  const f = (n) => (n == null ? '-' : n);
  const ind = v.indicators || {};
  return [
    `## ${v.quote?.name ?? v.symbol}（${v.symbol}）`,
    `现价 ${f(v.quote?.price)}，涨跌幅 ${f(v.quote?.pctChange)}%，市盈率 ${f(v.quote?.pe)}，市净率 ${f(v.quote?.pb)}，总市值 ${f(v.quote?.totalMcap)} 亿。`,
    `MA5 ${f(ind.ma5)} / MA10 ${f(ind.ma10)} / MA20 ${f(ind.ma20)} / MA60 ${f(ind.ma60)}`,
    `MACD：DIF ${f(ind.dif)}，DEA ${f(ind.dea)}，柱 ${f(ind.hist)}（${ind.macdSignal}）`,
    `RSI(14) ${f(ind.rsi14)}（${ind.rsiSignal}）；KDJ：K ${f(ind.k)}，D ${f(ind.d)}，J ${f(ind.j)}（${ind.kdjSignal}）。`,
    '以上为技术指标数值，仅描述现状，不构成买卖建议。',
  ].join('\n');
}

function renderScreens(v) {
  if (v.error) return `HiTrading 选股失败：${v.error}`;
  if (!v.rows?.length) return '未筛出符合条件的股票。';
  const cols = [
    { label: '代码', render: (r) => r.code }, { label: '名称', render: (r) => r.name },
    { label: '现价', render: (r) => r.price }, { label: '涨跌幅%', render: (r) => r.pctChange },
    { label: '市盈率', render: (r) => r.pe }, { label: '市净率', render: (r) => r.pb },
    { label: '总市值(亿)', render: (r) => r.totalMcapYi }, { label: '换手率%', render: (r) => r.turnover },
  ];
  return `按「${v.sortLabel}」筛选，命中 ${v.rows.length} 只：\n${toTable(v.rows, cols)}`;
}

function renderEnergy(v) {
  if (v.error) return `HiTrading 量能查询失败：${v.error}`;
  const st = v.stats || {};
  const f = (n) => (n == null ? '-' : n);
  const pct = (n) => (n == null ? '-' : `${n}%`);
  const spct = (n) => (n == null ? '-' : `${n > 0 ? '+' : ''}${n}%`);
  const lines = [`## 市场量能（最近 ${v.days} 个交易日${st.intraday ? '，盘中' : ''}）`];
  if (st.intraday) {
    // 盘中：今日尚未收盘，合计只是截至当前时刻的累计值，不做全天对比；实时量能看「今日累计 vs 昨日同一时刻」
    const sm = st.sameTime;
    lines.push(sm
      ? `最新交易日 ${f(st.date)}（盘中，截至 ${sm.asOfText}）：沪深两市累计成交 ${f(sm.latestCum)} 亿（不含京市，约占全市场 1%），昨日（${f(sm.prevDate)}）同期 ${f(sm.prevCum)} 亿，较昨日同期 ${sm.diff > 0 ? '+' : ''}${f(sm.diff)} 亿（${spct(sm.diffPct)}），实时量能「${f(sm.status)}」。${sm.stale ? '（分钟数据源暂未更新，同期数据为最近一次成功获取的结果）' : ''}`
      : `最新交易日 ${f(st.date)}（盘中）：沪深京累计成交 ${f(st.total)} 亿；今日尚未收盘，暂不做全天对比（同期数据暂缺）。`);
    lines.push(`近 5 日日均额 ${f(st.ma5)} 亿，区间均额 ${f(st.rangeAvg)} 亿，最高 ${f(st.rangeMax)} 亿，最低 ${f(st.rangeMin)} 亿（均不含今日）。`);
    if (v.sentiment) lines.push(`量能档位「${v.sentiment.zone.label}」按近 5 日日均额定，情绪分 ${v.sentiment.score}（${v.sentiment.label}）。`);
  } else {
    lines.push(
      `最新交易日 ${f(st.date)}：沪深京合计 ${f(st.total)} 亿（较前日 ${f(st.delta)} 亿），5 日均额 ${f(st.ma5)} 亿，量能状态「${f(st.status)}」（较 5 日均额 ${f(st.vsMa5Pct)}%）。`,
      `区间均额 ${f(st.rangeAvg)} 亿，最高 ${f(st.rangeMax)} 亿，最低 ${f(st.rangeMin)} 亿。`);
  }
  lines.push(`当日指数：上证 ${st.pctSh == null ? '-' : st.pctSh + '%'}，创业板 ${st.pctCyb == null ? '-' : st.pctCyb + '%'}，科创50 ${st.pctKc == null ? '-' : st.pctKc + '%'}。`);
  const rows = [...(v.series || [])].reverse().slice(0, 20);
  if (rows.length) {
    lines.push(toTable(rows, [
      { label: '日期', render: (r) => (r.partial ? `${r.date}（盘中）` : r.date) },
      { label: '沪市(亿)', render: (r) => r.sh }, { label: '深市(亿)', render: (r) => r.sz },
      { label: '京市(亿)', render: (r) => r.bj }, { label: '合计(亿)', render: (r) => r.total },
      { label: '较前日(亿)', render: (r) => r.delta },
      { label: '上证涨跌', render: (r) => pct(r.pctSh) }, { label: '创业板涨跌', render: (r) => pct(r.pctCyb) },
      { label: '科创50涨跌', render: (r) => pct(r.pctKc) },
    ]));
  }
  if (st.intraday) lines.push('盘中说明：今日尚未收盘，合计为截至当前时刻的累计值；较前日、5 日均额对比与全天量能状态在收盘后给出。');
  lines.push('口径：沪市=上证指数成交额，深市=深证综指成交额，京市=北证50成分股成交额（北交所无全市场指数）。以上为市场数据，不构成投资建议。');
  return lines.join('\n');
}

/** 分钟量能文本：近 5 个交易日「开盘起累计成交额」采样表 + 最新交易日与历史同期的对比。 */
function renderEnergyIntraday(v) {
  if (v.error) return `HiTrading 分钟量能查询失败：${v.error}`;
  const f = (n) => (n == null ? '-' : n);
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const series = v.series || [];
  const latest = series[series.length - 1] || {};
  const cmp = v.compare;
  const minutes = v.minutes || [];
  const lines = [`## 市场分钟量能（近 ${v.days} 个交易日累计成交额对比）`];
  if (v.stale) lines.push('注意：分钟数据源暂时取不到最新数据，以下为最近一次成功获取的结果。');
  if (cmp) {
    const pct = cmp.diffPct == null ? '-' : `${cmp.diffPct > 0 ? '+' : ''}${cmp.diffPct}%`;
    lines.push(`最新交易日 ${f(latest.date)} 截至 ${cmp.asOfText}：沪深两市累计成交 ${f(cmp.latestCum)} 亿（不含京市），昨日（${f(cmp.prevDate)}）同期 ${f(cmp.prevCum)} 亿，较昨日同期 ${cmp.diff > 0 ? '+' : ''}${f(cmp.diff)} 亿（${pct}），评估「${f(cmp.status)}」。`);
  }
  const partial = latest.coveredTo < minutes.length - 1;
  lines.push(`全天合计（亿）：${series.map((s) => `${s.date.slice(5)} ${f(s.total)}${s.isLatest && partial ? `（截至 ${cmp?.asOfText || '-'}）` : ''}`).join(' / ')}`);
  // 每半小时一个采样时刻；最新交易日盘中另加其截至时刻
  const idx = new Map(minutes.map((m, i) => [m, i]));
  const marks = [...new Set([600, 630, 660, 690, 810, 840, 870, 900, ...(cmp ? [cmp.asOf] : [])])]
    .filter((m) => idx.has(m)).sort((a, b) => a - b);
  const rows = marks.map((m) => {
    const row = { time: hhmm(m) };
    for (const s of series) {
      const i = idx.get(m);
      row[s.date] = i == null || i > s.coveredTo ? null : s.cum[i];
    }
    return row;
  });
  if (rows.length) {
    lines.push(toTable(rows, [
      { label: '时刻', render: (r) => r.time },
      ...series.map((s) => ({ label: s.date.slice(5), render: (r) => f(r[s.date]) })),
    ]));
  }
  lines.push('表中为各交易日开盘起截至该时刻的累计成交额（亿，沪深两市合计、不含京市——腾讯分时不提供北证50 分钟成交额，京市约占全市场 1%）。口径：沪市=上证指数成交额，深市=深证综指成交额。以上为市场数据，不构成投资建议。');
  if (v.notes?.length) lines.push(`提示：${v.notes.join('；')}。`);
  return lines.join('\n');
}

function renderPowerful(v) {
  if (v.error) return `HiTrading 强势股查询失败：${v.error}`;
  const f = (n) => (n == null ? '-' : n);
  const st = v.stats || {};
  const pct = (n) => (n == null ? '-' : `${n > 0 ? '+' : ''}${n}%`);
  const lines = [
    `## 强势股（${v.date} 当日涨幅 > ${v.pct}%）`,
    `${f(st.count)} 只（其中涨停 ${f(st.ztCount)} 只，最高连板 ${f(st.maxLbc) ?? '-'}，平均涨幅 ${f(st.avgPct)}%）。${v.note || ''}`,
    `最近交易日概览：${(v.dates || []).map((d) => `${d.date.slice(5)} ${d.count != null ? d.count + '只' : '未统计'}`).join(' / ')}`,
  ];
  const rows = (v.items || []).slice(0, 60);
  if (rows.length) {
    lines.push(toTable(rows, [
      { label: '代码', render: (r) => r.code }, { label: '名称', render: (r) => r.name },
      { label: '当日涨幅%', render: (r) => r.pct },
      { label: '涨停', render: (r) => (r.zt ? `${r.zt.lbc ?? 1}连板` : '-') },
      { label: '行业', render: (r) => r.industry || '-' },
      { label: '最新涨跌%', render: (r) => pct(r.latestPct) },
    ]));
    if ((v.items || []).length > rows.length) lines.push(`…共 ${v.items.length} 只，仅显示前 60 只。`);
  }
  lines.push('以上为市场数据，仅供研究参考，不构成投资建议。');
  return lines.join('\n');
}

function renderAuction(v) {
  if (v.error) return `HiTrading 盘前竞价查询失败：${v.error}`;
  const f = (n) => (n == null ? '-' : n);
  const pct = (n) => (n == null ? '-' : `${n > 0 ? '+' : ''}${f(n)}%`);
  const st = v.stats || {};
  const lines = [
    `## 盘前竞价（${v.date} · ${v.phaseLabel || v.phase}）`,
    `全市场 ${f(st.total)} 只（有效竞价 ${f(st.valid)}）：高开 ${f(st.up)} / 低开 ${f(st.down)} / 平开 ${f(st.flat)}，竞价涨停 ${f(st.limitUp)}、竞价跌停 ${f(st.limitDown)}，大幅高开(≥3%) ${f(st.high3)}、大幅低开(≤-3%) ${f(st.low3)}，平均竞价涨幅 ${pct(st.avgPct)}、中位数 ${pct(st.medianPct)}。`,
  ];
  if (st.hasVolume) lines.push(`竞价量 ${f(st.volumeShou)} 手，竞价额 ${f(st.amountYi)} 亿。`);
  if (v.indices?.length) lines.push(`指数竞价：${v.indices.map((x) => `${x.name} ${pct(x.openPct)}`).join(' / ')}`);
  if (v.compare?.hasStockSnapshot) lines.push(`较上一交易日（${f(v.compare.date)}）：高开家数 ${f(v.compare.deltaUp)}、竞价涨停 ${f(v.compare.deltaLimitUp)}、平均竞价涨幅 ${pct(v.compare.deltaAvgPct)}。`);
  if (v.distribution?.length) lines.push(`涨跌家数分布：${v.distribution.map((d) => `${d.label} ${d.count}`).join(' / ')}`);
  if (v.watchlist?.length) lines.push(`自选股竞价提示：${v.watchlist.slice(0, 12).map((r) => `${r.name}(${r.code}) ${r.tag} ${pct(r.openPct)}`).join('、')}${v.watchlist.length > 12 ? ` 等 ${v.watchlist.length} 只` : ''}`);
  const rows = (v.items || []).slice(0, 60);
  if (rows.length) {
    lines.push('竞价异动（按竞价涨幅降序，前 60 只）：');
    lines.push(toTable(rows, [
      { label: '代码', render: (r) => r.code }, { label: '名称', render: (r) => r.name },
      { label: '竞价格', render: (r) => f(r.open) }, { label: '昨收', render: (r) => f(r.prevClose) },
      { label: '竞价涨幅%', render: (r) => r.openPct == null ? '-' : (r.openPct > 0 ? '+' : '') + f(r.openPct) },
      { label: '竞价量(手)', render: (r) => f(r.volume) }, { label: '委比%', render: (r) => f(r.orderRatio) },
      { label: '行业', render: (r) => r.industry || '-' },
    ]));
    if ((v.items || []).length > rows.length) lines.push(`…共 ${v.items.length} 只，仅显示前 60 只。`);
  }
  if (v.note) lines.push(v.note);
  if (v.scanNote) lines.push(v.scanNote);
  lines.push('以上为市场数据，仅供研究参考，不构成投资建议。');
  return lines.join('\n');
}

function renderLimitUp(v) {
  if (v.error) return `HiTrading 涨停板查询失败：${v.error}`;
  const f = (n) => (n == null ? '-' : n);
  const st = v.stats || {};
  const lines = [
    `## 涨停板（${v.date}）`,
    `涨停 ${f(st.count)} 只：首板 ${f(st.firstCount)} 只、连板 ${f(st.againCount)} 只，最高 ${f(st.maxBoard)}（${f(st.maxLbc)} 板）；曾炸板 ${f(st.brokenCount)} 只，平均封单 ${f(st.avgFundWan)} 万，封单合计 ${f(st.totalFundYi)} 亿。${v.note || ''}`,
    `连板梯队：${(v.groups || []).map((g) => `${g.label} ${g.count}只`).join(' / ') || '无'}`,
    `最近交易日涨停家数：${(v.dates || []).map((d) => `${d.date.slice(5)} ${d.count != null ? d.count + '只' : '未统计'}`).join(' / ')}`,
  ];
  const rows = (v.items || []).slice(0, 80);
  if (rows.length) {
    lines.push(toTable(rows, [
      { label: '代码', render: (r) => r.code }, { label: '名称', render: (r) => r.name },
      { label: '连板', render: (r) => (r.lbc > 1 ? `${r.lbc}板` : '首板') },
      { label: '现价', render: (r) => r.price }, { label: '涨幅%', render: (r) => r.pct },
      { label: '首封', render: (r) => r.fbt || '-' }, { label: '炸板', render: (r) => r.zbc ?? '-' },
      { label: '封单(万)', render: (r) => r.fundWan ?? '-' }, { label: '行业', render: (r) => r.industry || '-' },
    ]));
    if ((v.items || []).length > rows.length) lines.push(`…共 ${v.items.length} 只，仅显示前 80 只。`);
  }
  lines.push('以上为市场数据，仅供研究参考，不构成投资建议。');
  return lines.join('\n');
}

function renderWeibo(v) {
  if (v.error) return `HiTrading 微博查询失败：${v.error}`;
  // 任务状态形态
  if (v.status) {
    const lines = [`微博提取任务：${v.status}${v.cancelRequested ? '（正在停止）' : ''}`];
    if (v.processed != null) lines.push(`已处理 ${v.processed} 条微博，含个股 ${v.withStocks ?? 0} 条；剩余待提取 ${v.remaining ?? '-'} 条。`);
    if (v.added?.length) lines.push(`新增自选：${v.added.map((x) => `${x.name}(${x.code})`).join('、')}`);
    if (v.updated?.length) lines.push(`更新提及：${v.updated.map((x) => `${x.name}(${x.code})`).join('、')}`);
    if (v.message) lines.push(v.message);
    if (v.error) lines.push(`错误：${v.error}`);
    return lines.join('\n');
  }
  // 提取结果形态
  if (v.processed !== undefined) {
    const lines = [`微博股票提取：${v.message || ''}`];
    if (v.raw) lines.push(`模型原始输出：\n${v.raw}`);
    if (v.added?.length) lines.push(`新增自选：${v.added.map((x) => `${x.name}(${x.code})`).join('、')}`);
    if (v.updated?.length) lines.push(`更新提及：${v.updated.map((x) => `${x.name}(${x.code})`).join('、')}`);
    if (v.withStocks != null) lines.push(`含个股的微博 ${v.withStocks} 条；剩余待提取 ${v.pendingLeft ?? 0} 条。`);
    return lines.join('\n');
  }
  const items = v.items || [];
  if (!items.length) return '未查询到微博。';
  const lines = items.map((w, i) => {
    const stats = `赞${w.attitudes} 评${w.comments} 转${w.reposts}`;
    return `${i + 1}. [${w.createdAt}] @${w.screenName}（${stats}）\n   ${(w.text || '').replace(/\s+/g, ' ').slice(0, 100)}`;
  });
  const bloggers = v.bloggers?.length ? `\n监控博主：${v.bloggers.map((b) => b.name).join('、')}` : '';
  return `微博监控（第 ${v.page} 页 / 共 ${v.total} 条）：\n${lines.join('\n')}${bloggers}\n以上为社交媒体内容，仅供参考，不构成投资建议。`;
}

function renderList(v, title, columns, emptyText) {
  if (v.error) return `${title}失败：${v.error}`;
  if (!v.items?.length) return emptyText;
  return `${title}（${v.items.length} 条）：\n${toTable(v.items, columns)}`;
}

function renderWatchlist(v) {
  const tnCols = PCT_N.map((n) => ({
    label: `T-${n}`, render: (r) => {
      const v = r.pctN?.[String(n)] ?? r.pctN?.[n];
      return v == null ? '-' : `${v}%`;
    },
  }));
  const body = renderList(v, '自选股', [
    { label: '代码', render: (r) => r.symbol }, { label: '名称', render: (r) => r.name },
    { label: '现价', render: (r) => r.price }, { label: '涨跌幅%', render: (r) => r.pctChange },
    ...tnCols,
    { label: '关注度', render: (r) => TIERS[r.tier] ?? '基础股' },
    { label: '领域', render: (r) => DOMAINS[r.domain] ?? '-' },
    { label: '标签', render: (r) => (r.tags?.length ? r.tags.join('、') : '-') },
    { label: '加入时间', render: (r) => (r.addedAt ? bjStamp(r.addedAt, 10) : '-') },
  ], '自选股为空。');
  const cloud = v.tagCloud?.length
    ? `\n标签统计：${v.tagCloud.map((t) => `${t.tag}(${t.count})`).join('、')}`
    : '';
  return body + cloud + '\n最新涨跌幅%：最新价相对上一交易日收盘（当日涨跌）。\nT-n%：最新价相对 T-(n+1) 日收盘的累计涨跌幅（如 T-1 为近 2 个交易日累计，T-10 为近 11 个交易日累计）。';
}

function renderTradeFill(v) {
  const dir = v.side === 'buy' ? '买入' : '卖出';
  const lines = [
    `## 模拟仓${dir}成交：${v.symbol} ${v.name}`,
    `成交价 ${v.price} × ${v.shares} 股 = ${v.amount} 元；可用现金 ${v.cash}。`,
    v.position ? `当前持仓：${v.position.shares} 股，加权成本 ${v.position.costPrice}。` : '该股已清仓。',
    '\n模拟仓为本地记账，不接券商、不构成交易建议。',
  ];
  return lines.filter(Boolean).join('\n');
}

function renderAccountAdjusted(v) {
  if (v.cashAdjusted) {
    return [
      '## 可用现金已修正',
      `现金：${v.prevCash} → ${v.cash} 元。`,
      `总资产 ${v.totalAssets}、已兑现 ${v.realizedPnl}（= 总资产 − 持仓浮盈 − 初始资金）、持仓浮盈 ${v.openPnl}、累计盈亏 ${v.netPnl} 均已随新现金重算。`,
      '本次修改只改「现金」这一项，未改动成交流水、持仓成本价与初始资金。',
      '\n模拟仓为本地记账，不接券商、不构成投资建议。',
    ].filter(Boolean).join('\n');
  }
  if (v.initialAdjusted) {
    return [
      '## 初始资金已修正',
      `初始资金：${v.prevInitial} → ${v.initial} 元。`,
      `现金 ${v.cash}、总资产 ${v.totalAssets}、已兑现 ${v.realizedPnl}（= 总资产 − 持仓浮盈 − 初始资金）、累计盈亏 ${v.netPnl} 均已随新初始资金重算。`,
      '本次修改只改「初始资金」这一项，未改动成交流水、可用现金与持仓成本价。',
      '\n模拟仓为本地记账，不接券商、不构成交易建议。',
    ].filter(Boolean).join('\n');
  }
  return '';
}


function renderCostAdjusted(v) {
  const fmtN = (n) => (n == null ? '-' : n);
  return [
    `## 模拟仓成本价已调整：${v.symbol} ${v.name}`,
    `成本价：${fmtN(v.prevCostPrice)} → ${fmtN(v.costPrice)}（持股 ${fmtN(v.shares)} 股）。`,
    '持仓累计盈亏已按新成本价重算：（现价 − 新成本价）× 股数；现金与成交流水不受影响。',
    '\n模拟仓为本地记账，不接券商、不构成投资建议。',
  ].join('\n');
}

function renderDayRecord(v) {
  const sign = (n) => (n == null ? '-' : `${n >= 0 ? '+' : ''}${n}`);
  const opNote = v.totalOpDayPnl != null
    ? `（不操作 ${sign(v.totalBaseDayPnl)}，操作增量 ${sign(v.totalOpDayPnl)}）`
    : '';
  const rangeNote = v.maxDayPnl != null || v.minDayPnl != null
    ? `日内最高 ${sign(v.maxDayPnl)}${v.maxDayPnlAt ? `（${v.maxDayPnlAt}）` : ''}，最低 ${sign(v.minDayPnl)}${v.minDayPnlAt ? `（${v.minDayPnlAt}）` : ''}。`
    : '';
  return [
    `## 模拟仓每日盈亏已记录：${v.date}（${v.source === 'manual' ? '手动' : '自动'}）`,
    `当日盈亏：${sign(v.totalDayPnl)}${opNote}；总资产 ${v.totalAssets ?? '-'}（现金 ${v.cash ?? '-'} + 持仓市值 ${v.totalValue ?? '-'}），持仓 ${v.positions ?? 0} 只。`,
    rangeNote,
    v.overwritten ? `当日原有记录已覆盖（旧当日盈亏 ${sign(v.prevTotalDayPnl)}）。` : '当日无历史记录，已新建。',
    '\n每个交易日 15:00 后自动记录一次；手动记录同日覆盖。模拟仓为本地记账，不构成投资建议。',
  ].join('\n');
}

function renderDayPnlList(v) {
  const sign = (n) => (n == null ? '-' : `${n >= 0 ? '+' : ''}${n}`);
  const items = v.items || [];
  const monthly = Array.isArray(v.monthly) ? v.monthly : [];
  const head = items.length || monthly.length
    ? `模拟仓每日盈亏记录（${v.month ? `${v.month}，` : ''}最近 ${items.length} 天${v.totalDays != null && v.totalDays !== items.length ? ` / 共 ${v.totalDays} 天` : ''}，最近在前）。今日：${v.today}${items[0]?.date === v.today ? '（已记录）' : '（未记录）'}\n`
    : '';
  if (!items.length && !monthly.length) return `${head}暂无每日盈亏记录。交易日 15:00 后自动记录；也可手动执行 daypnlRecord 记录当日账户盈亏。`;
  const monthlyRows = monthly.map((m) => {
    const opParts = [];
    if (m.totalMaxDayPnl != null) opParts.push(`日内最高累计 ${sign(m.totalMaxDayPnl)}${m.maxDays > 0 && m.maxDays < m.days ? `(${m.maxDays}/${m.days}天)` : ''}`);
    if (m.totalBaseDayPnl != null) opParts.push(`不操作 ${sign(m.totalBaseDayPnl)}`);
    if (m.totalOpDayPnl != null) opParts.push(`操作增量 ${sign(m.totalOpDayPnl)}${m.opDays < m.days ? `(${m.opDays}/${m.days}天)` : ''}`);
    const opNote = opParts.length ? `（${opParts.join('，')}）` : '';
    const bw = m.bestDay && m.worstDay
      ? (m.bestDay.date === m.worstDay.date
          ? `单日 ${m.bestDay.date.slice(5)} ${sign(m.bestDay.totalDayPnl)}`
          : `最佳 ${m.bestDay.date.slice(5)} ${sign(m.bestDay.totalDayPnl)} / 最差 ${m.worstDay.date.slice(5)} ${sign(m.worstDay.totalDayPnl)}`)
      : '-';
    return [
      m.month,
      `月累计盈亏 ${sign(m.totalDayPnl)}${opNote}`,
      `${m.days} 天（${m.winDays ?? 0}盈 ${m.lossDays ?? 0}亏${m.flatDays > 0 ? ` ${m.flatDays}平` : ''}）`,
      bw,
      `月末总资产 ${m.endAssets ?? '-'}`,
    ].join(' | ');
  });
  const rows = items.map((r) => [
    r.date,
    `当日盈亏 ${sign(r.totalDayPnl)}`,
    ...(r.maxDayPnl != null || r.minDayPnl != null
      ? [`日内最高 ${sign(r.maxDayPnl)}${r.maxDayPnlAt ? `（${r.maxDayPnlAt}）` : ''}`, `日内最低 ${sign(r.minDayPnl)}${r.minDayPnlAt ? `（${r.minDayPnlAt}）` : ''}`]
      : []),
    ...(r.totalOpDayPnl != null ? [`不操作 ${sign(r.totalBaseDayPnl)}`, `操作增量 ${sign(r.totalOpDayPnl)}`] : []),
    `总资产 ${r.totalAssets ?? '-'}`,
    `现金 ${r.cash ?? '-'}`,
    `持仓 ${r.positions ?? 0} 只`,
    r.source === 'auto' ? '自动' : '手动',
  ].join(' | '));
  const parts = [head];
  if (monthlyRows.length) parts.push(`按月累计（共 ${monthlyRows.length} 个月，最近在前）：\n${monthlyRows.join('\n')}\n`);
  if (rows.length) parts.push(`每日明细：\n${rows.join('\n')}`);
  else if (v.month) parts.push(`${v.month} 暂无每日明细。`);
  parts.push('\n记录口径：当日盈亏为该日收盘时点的账户当日盈亏合计（分段计算：昨日持仓按昨收、今日成交按成交价）；日内最高/最低取自当日 9:25–15:00 每分钟盘中采样的 totalDayPnl（含记录时点当前值）；日内最高累计 = 各交易日日内最高盈亏的直接加总（仅统计有数据的交易日，非可实现收益，仅供复盘参考）；操作增量 = 当日盈亏 − 昨日持仓不操作盈亏；来源 auto=收盘自动记录，manual=手动记录。');
  return parts.join('\n');
}

// 盘中每分钟盈亏采样：白话趋势摘要（点数、最新值、当日最高/最低及时间）
function renderIntraday(v) {
  const sign = (n) => (n == null ? '-' : `${n >= 0 ? '+' : ''}${n}`);
  const items = v.items || [];
  const head = items.length
    ? `模拟仓盘中盈亏采样（${v.date}，共 ${items.length} 个点，交易时段 9:25–11:30、13:00–15:00 每分钟一个）\n`
    : `模拟仓盘中盈亏采样：${v.date} 暂无采样点。交易日交易时段（9:25–11:30、13:00–15:00）每分钟自动落盘（盘中打开模拟仓页即可看到趋势图）。`;
  if (!items.length) return head;
  const last = v.last || items[items.length - 1];
  const waterLine = (() => {
    if (v.water == null) return '';
    const order = ['hs300', 'kcb50', 'cybz'];
    const rawIdx = v.indexWaters || (v.indexWater != null ? { hs300: { name: '沪深300', water: v.indexWater } } : {});
    const idxRows = [
      ...order.filter((k) => rawIdx[k]).map((k) => rawIdx[k]),
      ...Object.entries(rawIdx).filter(([k]) => !order.includes(k)).map(([, r]) => r),
    ];
    const cmp = idxRows.map((r) => {
      const diff = v.water - r.water;
      const rel = diff > 0 ? `强于 +${diff}` : diff < 0 ? `弱于 ${diff}` : '持平';
      return `${r.name} ${r.water}%（${rel}）`;
    }).join(' / ');
    return `水位：${v.water}%${v.waterReliable === false ? '（早段参考性有限）' : ''}${v.drawdown > 0 ? `，回撤 ${Math.round(v.drawdown)}` : ''}${cmp ? `；对照 ${cmp}` : ''}。`;
  })();
  const lines = items.slice(-12).map((p) => `${p.t} ${sign(p.totalDayPnl)}（总资产 ${p.totalAssets ?? '-'}）`);
  const lastStocks = Array.isArray(last.stocks) ? last.stocks : [];
  const stockLine = lastStocks.length
    ? `个股当日盈亏（最新）：${lastStocks.map((s) => `${s.name}${s.closed ? '（已清仓）' : ''} ${sign(s.dayPnl)}`).join(' / ')}。`
    : '';
  return [
    head,
    `最新：${last.t} ${sign(last.totalDayPnl)}；当日最高 ${v.max ? `${v.max.t} ${sign(v.max.totalDayPnl)}` : '-'}，最低 ${v.min ? `${v.min.t} ${sign(v.min.totalDayPnl)}` : '-'}${v.close ? `；收盘记录 ${sign(v.close.totalDayPnl)}` : ''}。`,
    waterLine,
    stockLine,
    '最近采样点：',
    lines.join('\n'),
    items.length > 12 ? `（仅显示最近 12 个点，共 ${items.length} 个）` : '',
  ].filter(Boolean).join('\n');
}

function renderPortfolio(v) {
  const sign = (n) => (n == null ? '-' : `${n > 0 ? '+' : ''}${n}`);
  const head = v.cash != null
    ? `模拟仓 · 可用现金 ${v.cash}${v.quotesReliable === false ? '，总资产/市值/盈亏：行情不可用（缺价不以 0 估值，暂不显示）' : `，总资产 ${v.totalAssets ?? '-'}（现金 + 持仓市值 ${v.totalValue}），初始资金 ${v.initialCash ?? '-'}，当日盈亏 ${v.totalDayPnl ?? '-'}${v.totalBaseDayPnl != null ? `（昨仓不操作 ${sign(v.totalBaseDayPnl)}，今日操作增量 ${sign(v.totalOpDayPnl)}）` : ''}${v.dayPnlSettled != null && v.dayPnlSettled !== 0 ? `（含已了结持仓 ${v.dayPnlSettled >= 0 ? '+' : ''}${v.dayPnlSettled}）` : ''}；已兑现 ${v.realizedPnl ?? '-'}（= 总资产 − 持仓浮盈 − 初始资金，已实现部分），持仓浮盈 ${v.openPnl ?? '-'}（Σ(现价−成本价)×股数），累计盈亏 ${v.netPnl ?? '-'}（= 已兑现 + 持仓浮盈 = 总资产 − 初始资金）`}。\n`
    : '';
  const notes = [];
  if (v.quotesReliable === false) notes.push('⚠ 行情接口不可用或持仓缺价：总资产、持仓市值、净盈亏、当日盈亏暂不显示（不以 0 估值误导），请稍后重试。');
  if (v.items?.some((r) => r.dayBought || r.daySold)) {
    notes.push('逐持仓「当日盈亏」按成交订单分段计算：昨日持仓×(现价−昨收) + 今日买入×(现价−买入价) + 今日卖出×(卖价−昨收) + 今日卖今买×(卖价−买入价)；账户当日盈亏 = 各持仓行求和，只由股数、当日成交与昨收/现价决定，与现金修正无关。「操作增量」= 实际当日盈亏 − 昨日持仓不操作盈亏 = 今日买入×(现价−买入均价) + 今日卖出×(卖价−现价)，正数表示今日操作优于不操作。当日清仓的持仓以「已清仓」行保留：当日盈亏与累计盈亏（周期已实现=累计卖出−累计买入）继续显示，持股数与市值置空，下一交易日起消失。');
  }
  const body = renderList(v, '模拟持仓', [
    { label: '代码', render: (r) => r.symbol }, { label: '名称', render: (r) => r.name },
    { label: '持股(最新/昨日)', render: (r) => `${r.shares ? r.shares : 0}/${r.prevShares ?? r.shares ?? 0}` }, { label: '成本价', render: (r) => r.costPrice },
    { label: '现价', render: (r) => r.price }, { label: '最新涨跌幅', render: (r) => (r.pctChange == null ? '-' : `${r.pctChange >= 0 ? '+' : ''}${r.pctChange}%`) },
    { label: '当日盈亏', render: (r) => (r.dayPnl == null ? '-' : `${r.dayPnl >= 0 ? '+' : ''}${r.dayPnl}`) },
    { label: '操作增量', render: (r) => (!(r.dayBought || r.daySold) || r.opDayPnl == null ? '-' : `${r.opDayPnl > 0 ? '+' : ''}${r.opDayPnl}`) },
    { label: '市值', render: (r) => r.marketValue },
    { label: '累计盈亏', render: (r) => r.pnl }, { label: '累计盈亏%', render: (r) => r.pnlPct },
  ], '模拟仓为空。可先 buy 买入建仓。');
  // 已了结持仓（清仓记录）：与「成交流水」「每日盈亏」同级，默认折叠不打印明细，
  //   仅在概要里点出数量并提示展开方式（页面「已了结持仓」按钮 / portfolio.list 的 clearedHistory）。
  const cleared = Array.isArray(v.clearedHistory) ? v.clearedHistory : [];
  if (cleared.length && !v.includeCleared) {
    const sumRealized = cleared.reduce((s, r) => s + (Number(r.realized) || 0), 0);
    notes.push(`另有 ${cleared.length} 个已了结持仓周期（跨清仓周期累计已实现 ${sumRealized >= 0 ? '+' : ''}${+sumRealized.toFixed(2)}），默认折叠：页面点「已了结持仓」按钮展开，或传 includeCleared:true 查看明细。`);
  }
  const clearedDetail = v.includeCleared && cleared.length
    ? '\n' + renderList({ items: cleared }, `已了结持仓（${cleared.length} 个持仓周期，最近在前）`, [
      { label: '代码', render: (r) => r.symbol }, { label: '名称', render: (r) => r.name },
      { label: '清仓日期', render: (r) => (r.closedAt ? bjStamp(r.closedAt, 16, 5) : '-') },
      { label: '持有天数', render: (r) => (r.heldDays != null ? `${r.heldDays} 天` : '-') },
      { label: '累计买入', render: (r) => r.buySum }, { label: '累计卖出', render: (r) => r.sellSum },
      { label: '盈亏', render: (r) => (r.realized >= 0 ? `+${r.realized}` : `${r.realized}`) },
      { label: '盈亏%', render: (r) => (r.buySum ? `${r.realized >= 0 ? '+' : ''}${+((r.realized / r.buySum) * 100).toFixed(2)}%` : '-') },
    ], '')
    : '';
  return head + body + clearedDetail + (notes.length ? `\n${notes.join('\n')}` : '');
}

function renderTrades(v) {
  return renderList(v, '成交流水', [
    { label: '时间', render: (r) => (r.time ? bjStamp(r.time) : '-') },
    { label: '方向', render: (r) => (r.side === 'buy' ? '买入' : '卖出') },
    { label: '代码', render: (r) => r.symbol }, { label: '名称', render: (r) => r.name },
    { label: '价格', render: (r) => r.price }, { label: '股数', render: (r) => r.shares },
    { label: '金额', render: (r) => r.amount },
  ], '暂无成交记录。');
}

function renderPortfolioSync(v) {
  const plans = Array.isArray(v.plans) ? v.plans : [];
  const rows = plans.map((p) => ({
    symbol: p.symbol,
    name: p.name,
    action: p.action === 'buy' ? '买入' : p.action === 'sell' ? '卖出' : '不变',
    shares: p.action === 'buy' || p.action === 'sell' ? p.shares : '-',
    price: p.action === 'buy' || p.action === 'sell' ? p.price : '-',
    from: `${p.from?.shares ?? 0} @ ${p.from?.costPrice ?? '-'}`,
    to: `${p.to?.shares ?? 0}${p.to?.costPrice ? ` @ ${p.to.costPrice}` : ''}`,
  }));
  const title = v.dryRun ? '同步持仓计划（dryRun 预览，未落盘）' : '同步持仓已执行';
  const body = renderList({ items: rows }, title, [
    { label: '代码', render: (r) => r.symbol }, { label: '名称', render: (r) => r.name },
    { label: '动作', render: (r) => r.action }, { label: '股数', render: (r) => r.shares },
    { label: '成交价', render: (r) => r.price },
    { label: '当前', render: (r) => r.from }, { label: '目标', render: (r) => r.to },
  ], '目标与当前持仓完全一致，无需任何买卖动作。');
  const s = v.summary;
  const tail = s
    ? `\n对齐后：可用现金 ${s.cash}，总资产 ${s.totalAssets}（持仓 ${s.items?.length ?? 0} 只），当日盈亏 ${s.totalDayPnl}。`
    : '\n这是预览，未写入任何流水；确认后传 dryRun:false 才会按「先卖后买」落盘。';
  return `${body}${tail}\n\n模拟仓为本地记账，不接券商、不构成交易建议。`;
}

function renderAlerts(v) {
  return renderList(v, '预警规则', [
    { label: 'ID', render: (r) => r.id }, { label: '代码', render: (r) => r.symbol },
    { label: '名称', render: (r) => r.name }, { label: '条件', render: (r) => r.condition },
    { label: '阈值', render: (r) => r.value },
    { label: '状态', render: (r) => (r.triggered ? '已触发' : r.enabled ? '监控中' : '停用') },
    { label: '最近触发', render: (r) => (r.lastTriggeredAt ? bjStamp(r.lastTriggeredAt, 16) : '-') },
  ], '预警规则为空。');
}

function renderSync(v) {
  if (v.error) return `HiTrading 数据同步失败：${v.error}`;
  const f = (s) => (s == null ? '-' : s);
  if (v.config) {
    const lines = [
      `## 数据同步（S3）`,
      `连接：${f(v.config.endpoint)} / ${f(v.config.bucket)}（prefix ${f(v.config.prefix)}，region ${f(v.config.region) || '默认'}）`,
    ];
    if (v.lastPush) lines.push(`上次上传：${bjStamp(v.lastPush.at)} · ${(v.lastPush.bytes / 1024).toFixed(1)} KB · ${v.lastPush.key}`);
    if (v.lastPull) lines.push(`上次恢复：${bjStamp(v.lastPull.at)} · 云端导出于 ${bjStamp(v.lastPull.restoredFrom)}`);
    if (v.note) lines.push(v.note);
    return lines.join('\n');
  }
  if (v.ok != null && v.bucket) return `S3 连接成功：bucket=${v.bucket}${v.note ? ' · ' + v.note : ''}`;
  if (v.key) {
    const rows = Object.entries(v.tables || {}).filter(([, n]) => n > 0).map(([t, n]) => `${t}×${n}`).join('、');
    return `上传完成：${(v.bytes / 1024).toFixed(1)} KB → ${v.key}${v.versionKey ? `（版本 ${v.versionKey}）` : ''}｜${rows || '无数据'}`;
  }
  if (v.dryRun) {
    const lines = (v.plan || []).map((p) => `${p.table}: 云端 ${p.remoteCount} · 本地 ${p.localCount} · 覆盖更新 ${p.toUpdate} · 新增 ${p.toAdd} · 本地独有保留 ${p.localOnly}`);
    return `恢复预览（云端导出于 ${bjStamp(v.exportedAt)}）：\n${lines.join('\n')}\n确认后用 apply:true 执行。`;
  }
  if (v.written) return `恢复完成（合并式）：${Object.entries(v.written).map(([t, n]) => `${t}×${n}`).join('、')}`;
  if (v.note) return v.note;
  return JSON.stringify(v).slice(0, 400);
}

function renderNews(v) {
  if (v.error) return `HiTrading 资讯查询失败：${v.error}`;
  const items = v.items ?? [];
  if (!items.length) return '未查询到资讯。';
  const lines = items.map((n, i) => `${i + 1}. [${n.date ?? n.showTime ?? ''}] ${n.title ?? n.summary}`).join('\n');
  return `${v.title}（${items.length} 条）：\n${lines}`;
}

function renderBacktest(v) {
  if (v.error) return `HiTrading 回测失败：${v.error}`;
  const f = (n) => (n == null ? '-' : n);
  const lines = [
    `## 回测结果：${v.symbol} · ${v.label}`,
    `初始资金 ${f(v.initial)}，期末 ${f(v.final)}，总收益 ${f(v.totalReturnPct)}%，年化 ${f(v.annualizedPct)}%。`,
    `最大回撤 ${f(v.maxDrawdownPct)}%，夏普 ${f(v.sharpe)}，交易 ${f(v.tradeCount)} 笔，胜率 ${f(v.winRate)}%。`,
  ];
  if (v.trades?.length) {
    lines.push('最近交易：');
    lines.push(toTable(v.trades, [
      { label: '买入日', render: (t) => t.buyDate }, { label: '卖出日', render: (t) => t.sellDate },
      { label: '买入价', render: (t) => t.buyPrice }, { label: '卖出价', render: (t) => t.sellPrice },
      { label: '盈亏%', render: (t) => t.pnlPct },
    ]));
  }
  lines.push('以上为历史数据回测，不构成投资建议，未来表现不可预知。');
  return lines.join('\n');
}

// ---------- apply ----------
export function apply(ctx) {
  const store = openStore();
  ctx.effect(() => () => { weiboDisposed = true; store.close(); });
  const tables = {
    watchlist: store.table('watchlist'),
    positions: store.table('positions'),
    alerts: store.table('alerts'),
    powerful: store.table('powerful'),   // 强势股按日缓存
    weibo: store.table('weibo'),         // 微博股票提取标记
    cash: store.table('cash'),           // 模拟仓现金账户（单行 key='account'）
    trades: store.table('trades'),       // 模拟仓成交流水
    auction: store.table('auction'),     // 盘前竞价 9:25 定格快照（按交易日）
    daily: store.table('daily'),         // 模拟仓每日盈亏记录（按北京时间日期，收盘后自动+手动）
    intraday: store.table('intraday'),   // 模拟仓盘中每分钟盈亏采样（key=日期:hhmm，9:25–15:00）
    sync: store.table('sync'),           // S3 数据同步配置与状态（key=config/last-push/last-pull）
    kbars: store.table('kbars'),         // 日K收盘价的当天缓存（T-n 涨跌幅用，减少对数据源的重复请求）
  };

  // 微博「提取股票」：用会话默认模型解析微博正文里的 A股标的
  // 提取任务的路由选择：优先 DeepSeek 官方（deepseek-official / deepseek-account），
  // 其次会话默认模型，最后第一个可用 Provider。可用带模型目录判断，避免选到空目录路由。
  // 坏路由黑名单：认证失败的 provider 在本次进程内不再尝试
  const badRoutes = new Set();
  // 提取专用模型（GUI 选择器写入 weibo 表 'extractor:model'；null = 跟随默认模型）
  const getExtractorModel = () => {
    try { return tables.weibo.get('extractor:model') || null; } catch { return null; }
  };
  const pickModel = async () => {
    const override = getExtractorModel();
    if (override?.provider && override.model && !badRoutes.has(`${override.provider}/*`)) {
      try {
        await ctx.llm.resolveModelInfo(override.provider, override.model);
        return { provider: override.provider, model: override.model, via: 'extractor-override' };
      } catch { /* 覆盖路由不可用则继续正常选择链 */ }
    }
    const tryRoute = async (providerId, fallbackModel) => {
      if (badRoutes.has(`${providerId}/*`)) return null;
      const models = await ctx.llm.listModels(providerId).catch(() => []);
      if (models.length) return { provider: providerId, model: (models.find((m) => m.id === fallbackModel) || models[0]).id };
      if (fallbackModel) {
        try {
          await ctx.llm.resolveModelInfo(providerId, fallbackModel);
          return { provider: providerId, model: fallbackModel };
        } catch { /* 该路由不可用 */ }
      }
      return null;
    };
    const candidates = [];
    const def = ctx.get('agentDefaultModel');
    const sel = def && typeof def.currentSelection === 'function' ? def.currentSelection() : null;
    if (sel?.provider && sel?.model) candidates.push([sel.provider, sel.model]);
    for (const p of ['deepseek-official', 'deepseek-account']) {
      for (const m of ['deepseek-chat', 'deepseek-flash', 'deepseek-v4-pro']) candidates.push([p, m]);
    }
    for (const [providerId, modelId] of candidates) {
      const hit = await tryRoute(providerId, modelId);
      if (hit) return hit;
    }
    for (const provider of ctx.llm.listProviders() || []) {
      const hit = await tryRoute(provider.id);
      if (hit) return hit;
    }
    throw new Error('没有可用的模型 Provider（qianfan 需要 QIANFAN_API_KEY；deepseek-official 需要 DEEPSEEK_API_KEY 或账号登录）');
  };

  const llmText = async ({ system, user, maxTokens = 1500 }) => {
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const route = await pickModel();
      try {
        return await llmTextOnce({ route, system, user, maxTokens });
      } catch (e) {
        lastErr = e;
        // 认证类失败：把整个 provider 拉黑，换下一个候选路由
        if (/api key|Authentication|MISSING_CREDENTIAL|INVALID_CREDENTIAL|ACCOUNT_SIGN_IN/i.test(String(e.message))) {
          badRoutes.add(`${route.provider}/*`);
          continue;
        }
        throw e;
      }
    }
    throw lastErr || new Error('模型调用失败');
  };

  const llmTextOnce = async ({ route, system, user, maxTokens }) => {
    let text = '';
    let finish = null;
    const stream = ctx.llm.stream({
      provider: route.provider,
      model: route.model,
      maxTokens,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      purpose: 'hitrading-weibo-extract',
    });
    for await (const chunk of stream) {
      if (chunk.type === 'text-delta') text += chunk.text;
      else if (chunk.type === 'finish') finish = chunk.reason;
    }
    if (finish?.kind === 'error') throw new Error(`模型调用失败：${finish.failure?.message || finish.failure?.code || '未知错误'}`);
    if (finish?.kind === 'max-tokens') throw new Error('模型输出超过上限被截断，请减小 batch 后重试');
    if (finish?.kind === 'aborted') throw new Error('模型调用被取消');
    if (!text.trim()) throw new Error('模型没有返回内容');
    return text;
  };

  const EXTRACT_SYSTEM = [
    '你是 A股标的抽取器。输入是若干条微博，每条带 id。',
    '任务：找出每条微博明确提到的 A股上市公司（沪深京主板/创业板/科创板/北交所股票、A股上市 ETF）。',
    '规则：',
    '1. 只提取明确指代上市公司或 A股 ETF 的名称/代码；板块、行业、概念、指数、海外公司、港股、美股都不要。',
    '2. 名称要写公司常用简称（如“君正股份”），有 6 位代码就填 code，不确定就省略 code。',
    '3. 同一条微博里重复出现的同一家公司只保留一次。',
    '4. 没有任何股票时给空数组。',
    '只输出 JSON，不要解释、不要 Markdown。格式：',
    '{"items":[{"id":"微博id","stocks":[{"code":"600519","name":"贵州茅台"}]}]}',
  ].join('\n');

  // ----- 微博提取：后台任务 -----
  const WEIBO_TASK_KEY = 'task:current';
  let weiboTask = null;
  let weiboDisposed = false;

  const saveWeiboTask = (t) => {
    weiboTask = t;
    try { tables.weibo.put(WEIBO_TASK_KEY, t); } catch { /* 持久化失败不影响运行 */ }
    return t;
  };
  const loadWeiboTask = () => {
    try { return tables.weibo.get(WEIBO_TASK_KEY) || null; } catch { return null; }
  };
  const mergeStocks = (base, extra) => {
    const m = new Map((base || []).map((x) => [x.code, x]));
    for (const x of extra || []) if (!m.has(x.code)) m.set(x.code, x);
    return [...m.values()];
  };

  // 上次任务因宿主重启中断：标记为 interrupted，避免永远显示「进行中」
  {
    const stale = loadWeiboTask();
    if (stale?.status === 'running') {
      saveWeiboTask({ ...stale, status: 'interrupted', error: '宿主重启导致任务中断', finishedAt: new Date().toISOString() });
    }
  }

  const runWeiboTask = async ({ batch = 20, maxBatches = 20 } = {}) => {
    const id = `w${Date.now()}`;
    saveWeiboTask({
      id, status: 'running', batch, maxBatches,
      processed: 0, batches: 0, withStocks: 0,
      added: [], updated: [], remaining: null,
      startedAt: new Date().toISOString(), finishedAt: null, error: null,
    });
    try {
      for (let i = 0; i < maxBatches; i++) {
        if (weiboDisposed) throw new Error('插件已卸载，任务终止');
        if (weiboTask.cancelRequested) { weiboTask.status = 'cancelled'; break; }
        const runBatch = async (size) => extractStocksFromWeibos({
          batch: size,
          tables,
          analyze: async ({ items, pending }) => {
            const payload = items.map((w) => `[${w.id}] @${w.screenName}：${w.text}`).join('\n');
            return llmText({
              system: EXTRACT_SYSTEM,
              user: `共 ${items.length} 条微博需要抽取（还有 ${pending} 条待处理）：\n${payload}`,
              // 每条微博可能抽出多只股票：按 260 token/条 预留，上限 8000
              maxTokens: Math.min(8000, 800 + items.length * 260),
            });
          },
        });
        // 单批失败（如模型输出异常）：减半重试一次，仍失败则记录后继续后面的批次
        let r;
        let lastErr = null;
        for (const size of [batch, Math.max(3, Math.ceil(batch / 2))]) {
          try { r = await runBatch(size); lastErr = null; break; }
          catch (e) { lastErr = e; }
        }
        if (!r) {
          weiboTask.failedBatches = (weiboTask.failedBatches || 0) + 1;
          weiboTask.lastError = errMsg(lastErr);
          saveWeiboTask(weiboTask);
          if (weiboTask.failedBatches >= 3) throw new Error(`连续 ${weiboTask.failedBatches} 批失败：${weiboTask.lastError}`);
          continue;
        }
        if (!r.processed) { weiboTask.note = r.message || '没有新的微博需要提取'; break; }
        weiboTask.processed += r.processed;
        weiboTask.batches += 1;
        weiboTask.withStocks += r.withStocks || 0;
        weiboTask.added = mergeStocks(weiboTask.added, r.added);
        weiboTask.updated = mergeStocks(weiboTask.updated, r.updated);
        weiboTask.remaining = r.pendingLeft ?? null;
        saveWeiboTask(weiboTask);
        if (!r.pendingLeft) break;
      }
      if (weiboTask.status === 'running') weiboTask.status = 'done';
    } catch (e) {
      weiboTask.status = 'error';
      weiboTask.error = errMsg(e);
    } finally {
      weiboTask.finishedAt = new Date().toISOString();
      delete weiboTask.cancelRequested;
      saveWeiboTask(weiboTask);
      ctx.logger.info(`[HiTrading] 微博提取任务结束：${weiboTask.status}，共处理 ${weiboTask.processed} 条`);
    }
  };

  const weiboOps = {
    // 提取任务状态（Host 侧持有：脱离 HTTP 请求生命周期，离开页面/切 Tab 不中断）
    'weibo.extract': async (args = {}) => {
      if (weiboTask?.status === 'running') {
        return { ...weiboTask, alreadyRunning: true, message: '提取任务已在后台运行' };
      }
      void runWeiboTask({
        batch: Math.min(50, Math.max(1, Number(args.batch) || 20)),
        maxBatches: Math.min(50, Math.max(1, Number(args.maxBatches) || 20)),
      });
      // runWeiboTask 在首个 await 前已同步置为 running
      return { ...weiboTask, message: '提取任务已启动（后台运行，离开页面不会中断）' };
    },
    'weibo.task': async () => weiboTask || loadWeiboTask() || { status: 'idle' },
    'weibo.cancel': async () => {
      if (weiboTask?.status !== 'running') return { ...(weiboTask || { status: 'idle' }), message: '当前没有运行中的任务' };
      weiboTask.cancelRequested = true;
      saveWeiboTask(weiboTask);
      return { ...weiboTask, message: '已请求停止，当前批次结束后退出' };
    },
    'weibo.model.get': async () => ({ override: getExtractorModel() }),
    'weibo.model.options': async () => {
      const options = [];
      const def = ctx.get('agentDefaultModel');
      const sel = def && typeof def.currentSelection === 'function' ? def.currentSelection() : null;
      for (const provider of ctx.llm.listProviders() || []) {
        const models = await ctx.llm.listModels(provider.id).catch(() => []);
        for (const m of models) {
          options.push({
            provider: provider.id, model: m.id, name: m.name || m.id,
            isDefault: !!(sel && sel.provider === provider.id && sel.model === m.id),
          });
        }
      }
      return { options, defaultRoute: sel || null };
    },
    'weibo.model.set': async (args = {}) => {
      const provider = String(args.provider || '').trim();
      const model = String(args.model || '').trim();
      if (!provider || !model) {
        tables.weibo.put('extractor:model', null);
        return { override: null, message: '已恢复为跟随默认模型' };
      }
      // 立即验证该路由可用
      await ctx.llm.resolveModelInfo(provider, model);
      const override = { provider, model };
      tables.weibo.put('extractor:model', override);
      return { override, message: `提取模型已设为 ${provider}/${model}` };
    },
    'weibo.stats': async (args = {}) => weiboExtractStats({ tables, sample: Number(args.sample) || 50 }),
  };

  ctx.systemPrompt.section({ name: 'hitrading:disclaimer', order: 9000, text: DISCLAIMER });

  // 客户端面板使用的鉴权 HTTP 路由（同源 /api/hitrading）
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/hitrading',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        let op;
        let args;
        if (request.method === 'GET') {
          const url = new URL(request.url);
          op = url.searchParams.get('op');
          args = Object.fromEntries(url.searchParams.entries());
          delete args.op;
          for (const k of Object.keys(args)) {
            const v = args[k];
            if (v === '') { delete args[k]; continue; }
            if (/^-?\d+(\.\d+)?$/.test(v)) args[k] = Number(v);
            else if (v === 'true') args[k] = true;
            else if (v === 'false') args[k] = false;
          }
          if (args.symbols !== undefined && !Array.isArray(args.symbols)) {
            args.symbols = String(args.symbols).split(',').filter(Boolean);
          }
        } else {
          const body = await request.json().catch(() => ({}));
          op = body.op;
          args = body.args ?? body;
          if (body.op) delete args.op;
        }
        if (op === 'skill.doc') {
          const content = await readFile(SKILL_PATH, 'utf8');
          return Response.json({ ok: true, value: { path: 'skills/hitrading/SKILL.md', content } });
        }
        // 服务状态与启停（面板头部按钮）
        if (op && Object.prototype.hasOwnProperty.call(serviceOps, op)) {
          return Response.json({ ok: true, value: await serviceOps[op]() });
        }
        // 微博提取需要 Host 的模型通道（独立 8099 服务不支持）
        if (op && Object.prototype.hasOwnProperty.call(weiboOps, op)) {
          return Response.json({ ok: true, value: await weiboOps[op](args) });
        }
        const value = await runOp(op, args, tables);
        return Response.json({ ok: true, value });
      } catch (e) {
        return Response.json({ ok: false, error: errMsg(e) }, { status: 400 });
      }
    },
  }), 'hitrading: api route');

  // 1) 行情
  ctx.tools.register(defineTool({
    name: 'hitrading_quote',
    description: '查询沪深 A股/场内基金(ETF)实时行情（现价、涨跌幅、市盈率、市净率、市值、换手率等）。入参为 6 位代码数组（股票或 ETF），一次可查多只。',
    parameters: { symbols: { type: 'array', required: true, items: { type: 'string' }, description: '6 位 A股代码数组，如 ["600519","000001","300750"]' } },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderQuotes(v) }] },
    execute: (args) => runOp('quote', args, tables),
    presentCall: (a) => ({ card: 'generic', title: 'A股行情查询', rawInput: a.symbols }),
  }));

  // 2) K线
  ctx.tools.register(defineTool({
    name: 'hitrading_kline',
    description: '获取单只 A股的历史 K线（日线/周线/月线或分钟线），用于走势判断与技术分析。返回开高低收与成交量。',
    parameters: {
      symbol: { type: 'string', required: true, description: '6 位 A股代码，如 600519' },
      period: { type: 'string', enum: ['day', 'week', 'month', 'm5', 'm15', 'm30', 'm60'], description: '周期：day 日线，week 周线，month 月线，m5/m15/m30/m60 分钟线；默认 day' },
      limit: { type: 'integer', description: '返回条数，1~1000，默认 60' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderKline(v) }] },
    execute: (args) => runOp('kline', args, tables),
    presentCall: (a) => ({ card: 'generic', title: 'A股K线', rawInput: { symbol: a.symbol, period: a.period } }),
  }));

  // 3) 分析
  ctx.tools.register(defineTool({
    name: 'hitrading_analysis',
    description: '对单只 A股做技术与基本面概览：计算 MA/MACD/RSI/KDJ 关键指标并结合现价、估值给出数值化解读。结果仅描述现状，不构成买卖建议。',
    parameters: { symbol: { type: 'string', required: true, description: '6 位 A股代码，如 600519' } },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderAnalysis(v) }] },
    execute: (args) => runOp('analysis', args, tables),
    presentCall: (a) => ({ card: 'generic', title: 'A股个股分析', rawInput: { symbol: a.symbol } }),
  }));

  // 4) 选股
  ctx.tools.register(defineTool({
    name: 'hitrading_screen',
    description: '按成交额/涨跌幅/换手率/市值等对全市场 A股排序，并可叠加市盈率、市值、涨跌幅、换手率等区间过滤，返回匹配股票列表。',
    parameters: {
      sort: { type: 'string', enum: ['amount', 'changepercent', 'turnoverratio', 'mktcap'], description: '排序字段：amount=成交额，changepercent=涨跌幅，turnoverratio=换手率，mktcap=总市值；默认 amount' },
      limit: { type: 'integer', description: '最多返回条数，1~300，默认 30' },
      peMin: { type: 'number', description: '市盈率下限（>0）' }, peMax: { type: 'number', description: '市盈率上限' },
      mcapMinYi: { type: 'number', description: '总市值下限（亿元）' }, mcapMaxYi: { type: 'number', description: '总市值上限（亿元）' },
      pctMin: { type: 'number', description: '涨跌幅下限（%）' }, pctMax: { type: 'number', description: '涨跌幅上限（%）' },
      turnoverMin: { type: 'number', description: '换手率下限（%）' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderScreens(v) }] },
    execute: (args) => runOp('screen', args, tables),
    presentCall: (a) => ({ card: 'generic', title: 'A股选股筛选', rawInput: a }),
  }));

  // 5) 市场量能
  ctx.tools.register(defineTool({
    name: 'hitrading_market_energy',
    description: '查询沪深京三市成交额（亿元）。默认（日级）：最近 20/40/60 个交易日的成交额序列、5 日均额、区间最高/最低、量能状态（放量/平量/缩量）与主要指数当日涨跌幅；传 intraday=true（分钟级）：近 5 个交易日每日开盘起截至每一分钟的累计成交额（沪深两市口径、不含京市，约占全市场 1%），并给出最新交易日截至当前分钟与昨日同一时刻的对比（判断当前量能相对昨日同期是放量还是缩量）。盘中（最新交易日未收盘）日级结果不做全天对比：量能状态按「今日累计成交额 ÷ 昨日同一时刻的累计成交额」（沪深两市口径）判定，5 日均额、区间统计与量能档位只按已收盘交易日计算；收盘后恢复全天口径。',
    parameters: {
      days: { type: 'integer', enum: [20, 40, 60], description: '日级查询的统计区间交易日数：20（默认）/40/60；intraday=true 时忽略' },
      intraday: { type: 'boolean', description: 'true=分钟级：近 5 个交易日累计成交额的历史同期对比；默认 false=日级量能' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: v?.minutes ? renderEnergyIntraday(v) : renderEnergy(v) }] },
    execute: (args) => runOp(args.intraday ? 'energyIntraday' : 'energy', args, tables),
    presentCall: () => ({ card: 'generic', title: '市场量能' }),
  }));

  // 6) 自选
  ctx.tools.register(defineTool({
    name: 'hitrading_watchlist',
    description: '管理自选股：加入、移除、查看（含实时行情），可为每只设置关注度（基础股/精选股/交易股，默认基础股）、领域分类（大金融/消费/周期/科技，单选，默认空）与多个标签（如 ["白酒","核心资产"]），并可按关注度、领域或标签筛选。',
    parameters: {
      action: { type: 'string', required: true, enum: ['add', 'remove', 'list', 'set-tier', 'set-tags', 'set-domain'], description: 'add 加入 / remove 移除 / list 查看 / set-tier 设置关注度 / set-tags 设置标签 / set-domain 设置领域分类' },
      symbols: { type: 'array', items: { type: 'string' }, description: '6 位 A股代码数组（add/remove/set-tier/set-tags/set-domain 时必填）' },
      tier: { type: 'string', enum: ['basic', 'selected', 'trading'], description: '关注度：basic 基础股（默认）/ selected 精选股 / trading 交易股；add 与 set-tier 可用' },
      domain: { type: 'string', enum: ['finance', 'consumer', 'cyclical', 'tech'], description: '领域分类（单选）：finance 大金融 / consumer 消费 / cyclical 周期 / tech 科技；add 与 set-domain 可用，set-domain 传空清除' },
      tags: { type: 'array', items: { type: 'string' }, description: '标签数组（每只最多 10 个，单个≤12字）：add 时随新增写入；set-tags 时全量替换' },
      tag: { type: 'string', description: 'list 时按单个标签过滤，如 tag=白酒' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderWatchlist(v) }] },
    execute: ({ action, symbols, tier, domain, tags, tag }) => runOp(
      action === 'set-tier' ? 'watchlist.setTier' : action === 'set-domain' ? 'watchlist.setDomain' : action === 'set-tags' ? 'watchlist.setTags' : `watchlist.${action}`,
      { symbols, tier, domain, tags, tag },
      tables,
    ),
    presentCall: (a) => ({ card: 'generic', title: '自选股管理', rawInput: a }),
  }));

  // 7) 强势股
  ctx.tools.register(defineTool({
    name: 'hitrading_powerful',
    description: '查询强势股：指定交易日（默认最新交易日）全市场涨幅超过 7% 的股票（含涨停连板、行业板块、最新涨跌），并返回最近 10 个交易日每天的强势股数量。历史日期首次查询会扫描全市场日K（约 20 秒）并缓存。',
    parameters: {
      date: { type: 'string', description: '交易日 YYYY-MM-DD（可选，默认最新交易日；仅支持最近 10 个交易日）' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderPowerful(v) }] },
    execute: (args) => runOp('powerful', args, tables),
    presentCall: (a) => ({ card: 'generic', title: '强势股', rawInput: a.date || '最新交易日' }),
  }));

  // 8) 涨停板
  ctx.tools.register(defineTool({
    name: 'hitrading_limitup',
    description: '查询涨停板：指定交易日（默认最新交易日）全市场涨停股票，按连板数分组（首板/二板/三板…），含封板时间、封单资金、炸板次数、行业与最近 10 个交易日每日涨停家数。数据源为东财涨停看板，盘中为实时、收盘后定稿。',
    parameters: {
      date: { type: 'string', description: '交易日 YYYY-MM-DD（可选，默认最新交易日；仅支持最近 10 个交易日）' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderLimitUp(v) }] },
    execute: (args) => runOp('limitup', args, tables),
    presentCall: (a) => ({ card: 'generic', title: '涨停板', rawInput: a.date || '最新交易日' }),
  }));

  // 9) 盘前竞价
  ctx.tools.register(defineTool({
    name: 'hitrading_auction',
    description: '查询盘前集合竞价（9:15–9:25）：当日竞价异动股票（大幅高开/低开、竞价涨停/跌停、抢筹/砸盘）、四大指数竞价涨跌、全市场涨跌家数分布、竞价量与委比、自选股竞价提示；支持最近 10 个交易日切换与昨日对比。竞价时段实时轮询，9:25 定格快照落库，非交易时段用开盘价重建。仅供研究参考，不构成投资建议。',
    parameters: {
      date: { type: 'string', description: '交易日 YYYY-MM-DD（可选，默认最新交易日；仅支持最近 10 个交易日）' },
      force: { type: 'boolean', description: '竞价时段跳过 45s 缓存强制刷新（可选，默认 false）' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderAuction(v) }] },
    execute: (args) => runOp('auction', args, tables),
    presentCall: (a) => ({ card: 'generic', title: '盘前竞价', rawInput: a.date || '最新交易日' }),
  }));

  // 10) 微博监控
  ctx.tools.register(defineTool({
    name: 'hitrading_weibo',
    description: '微博监控：action=list 查询已入库微博（按时间倒序，支持博主/关键词/近 N 天过滤，带点赞/评论/转发数）；action=extract 用模型解析未提取微博里的 A股标的并写入自选（已存在则只更新最后提及时间，已提取过的微博不重复处理）。需本地已运行 Weibo Crawler 服务（默认 127.0.0.1:15001）。',
    parameters: {
      action: { type: 'string', enum: ['list', 'extract', 'task', 'cancel'], description: 'list 查看（默认）/ extract 启动提取任务 / task 查询任务进度 / cancel 停止任务' },
      page: { type: 'integer', description: '页码，默认 1' },
      pageSize: { type: 'integer', description: '每页条数 1~200，默认 30' },
      userId: { type: 'string', description: '按博主 user_id 过滤（可选）' },
      keyword: { type: 'string', description: '关键词过滤（可选）' },
      days: { type: 'integer', description: '只看最近 N 天（可选）' },
      batch: { type: 'integer', description: 'extract 时本次处理条数 1~50，默认 20' },
      debug: { type: 'boolean', description: 'extract 时返回模型原始输出，用于排查解析问题' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderWeibo(v) }] },
    execute: (args) => {
      if (args.action === 'extract' || args.action === 'task' || args.action === 'cancel') {
        return weiboOps[`weibo.${args.action}`](args);
      }
      return getWeibos(args, tables);
    },
    presentCall: (a) => ({ card: 'generic', title: '微博监控', rawInput: a }),
  }));

  // 11) 模拟仓
  ctx.tools.register(defineTool({
    name: 'hitrading_portfolio',
      description: '模拟仓交易与持仓（纯本地记账，不接券商、不下真实订单）：买入/卖出按实时现价成交（可指定价格），成本价按成交订单摊薄重算（每笔成交后 成本=（累计买入−累计卖出）/当前股数，支持手动调整），带现金账户（初始 171 万）与成交流水；sync 智能对齐实盘持仓（按截图股数/成本反算补买卖流水）；查看实时市值、累计盈亏、当日盈亏（逐持仓口径：股数+当日成交+昨收/现价分段计算后求和，与现金修正无关，清仓不丢已实现盈亏）；当日清仓的持仓保留在列表（保留当日盈亏与总盈亏，持股数与市值置空），下一交易日起不再显示（当日再买入自动复活）；盘中交易时段（9:25–11:30、13:00–15:00）每分钟自动采样当日盈亏（intraday，趋势图标注最高/最低）；每日盈亏记录（交易日 15:00 后自动记录当日账户盈亏及日内最高/最低，可手动记录/覆盖）。',
    parameters: {
      action: { type: 'string', required: true, enum: ['buy', 'sell', 'sentence', 'setCost', 'setCash', 'setInitial', 'sync', 'list', 'trades', 'daypnl', 'daypnlRecord', 'intraday', 'reset'], description: 'buy 买入 / sell 卖出 / sentence 一句话下单（如：买入胜宏科技500股价格145.11、卖出胜宏科技500股、清仓胜宏科技）/ setCost 调整持仓成本价 / setCash 修正可用现金（cash 目标值或 adjustment 增量）/ setInitial 修正初始资金（initial 目标值）/ sync 智能对齐实盘（按 holdings 反算补齐买卖流水，先 dryRun:true 预览）/ list 查看持仓 / trades 成交流水 / daypnl 查看每日盈亏记录 / daypnlRecord 记录（覆盖）当日盈亏 / intraday 查看盘中每分钟盈亏采样（9:25–15:00）/ reset 重置模拟仓' },
      text: { type: 'string', description: 'sentence 必填：一句话指令，如「买入胜宏科技500股价格145.11」「卖出胜宏科技500股价格145.11」「清仓胜宏科技」' },
      symbol: { type: 'string', description: '6 位 A股代码或股票名称/拼音（buy/sell/setCost 必填；传名称/拼音时自动查询代码，多候选时报错提示候选列表）' },
      shares: { type: 'integer', description: '股数（buy/sell 必填，正整数）' },
      price: { type: 'number', description: '成交价（可选，默认按实时现价成交）' },
      costPrice: { type: 'number', description: '新成本价（setCost 必填，正数；调整后累计盈亏按新成本重算，现金与流水不变）' },
      count: { type: 'integer', description: 'daypnl/trades 返回条数，默认 30' },
      month: { type: 'string', description: 'daypnl 按月份筛选（YYYY-MM，可选）' },
      date: { type: 'string', description: 'intraday 采样日期（YYYY-MM-DD，缺省今天）' },
      keepPositions: { type: 'boolean', description: 'reset 时是否保留现有持仓（默认 false 清空）' },
      holdings: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { symbol: { type: 'string' }, shares: { type: 'number' }, costPrice: { type: 'number' }, realizedPnl: { type: 'number' }, name: { type: 'string' } } }, description: 'sync 必填：目标持仓快照数组 [{symbol,shares,costPrice,realizedPnl?}, ...]；shares=0 表示已清仓，realizedPnl 为截图累计盈亏（用于反推卖价）' },
      dryRun: { type: 'boolean', description: 'sync 时 true 只返回反算计划不落盘（默认 false 直接执行）' },
      cash: { type: 'number', description: 'setCash 现金目标值（≥0；直接覆盖当前可用现金，不改流水/持仓/初始资金）' },
      initial: { type: 'number', description: 'setInitial 初始资金目标值（正数；默认 1710000，已兑现 = 总资产 − 持仓浮盈 − 初始资金 随之重算）' },
      adjustment: { type: 'number', description: 'setCash 可选：在当前现金基础上的增量（正/负），与 cash 二选一' },
      includeCleared: { type: 'boolean', description: 'list 时是否在文本输出里展开「已了结持仓」明细（默认 false 仅给概要计数与合计盈亏；页面另有「已了结持仓」按钮）' },
    },
    output: {
      schema: { type: 'json' },
      render: (_a, v) => [{
        type: 'text',
        text: v.cashAdjusted || v.initialAdjusted ? renderAccountAdjusted(v) : (v.costAdjusted ? renderCostAdjusted(v) : (v.side ? renderTradeFill(v) : (v.source ? renderDayRecord(v) : (Array.isArray(v.plans) ? renderPortfolioSync(v) : (v.max !== undefined && Array.isArray(v.items) ? renderIntraday(v) : (v.today && Array.isArray(v.items) ? renderDayPnlList(v) : (Array.isArray(v.items) && v.items[0]?.side ? renderTrades(v) : renderPortfolio(v)))))))),
      }],
    },
    execute: ({ action, text, symbol, shares, price, costPrice, count, month, date, keepPositions, holdings, dryRun, cash, initial, adjustment, includeCleared }) => runOp(`portfolio.${action}`, { text, symbol, shares, price, costPrice, count, month, date, keepPositions, holdings, dryRun, cash, initial, adjustment, includeCleared }, tables),
    presentCall: (a) => ({ card: 'generic', title: '模拟仓', rawInput: a }),
  }));

  // 12) 资讯
  ctx.tools.register(defineTool({
    name: 'hitrading_news',
    description: '获取 A股资讯：快讯（news）、个股公告（announcement，需代码）、龙虎榜（lhb，全市场最近交易日）。',
    parameters: {
      type: { type: 'string', required: true, enum: ['news', 'announcement', 'lhb'], description: '类型：news 快讯 / announcement 公告 / lhb 龙虎榜' },
      symbol: { type: 'string', description: '6 位 A股代码，announcement 类型可选填（不填查全部公告）' },
      count: { type: 'integer', description: '返回条数，默认 20，上限 50' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderNews(v) }] },
    execute: (args) => runOp('news', args, tables),
    presentCall: (a) => ({ card: 'generic', title: 'A股资讯', rawInput: a }),
  }));

  // 13) 回测
  ctx.tools.register(defineTool({
    name: 'hitrading_backtest',
    description: '对单只 A股跑内置量化策略回测（双均线 / MACD / RSI 超买超卖），输出收益、回撤、夏普、胜率与最近交易。纯本地计算。',
    parameters: {
      symbol: { type: 'string', required: true, description: '6 位 A股代码' },
      strategy: { type: 'string', required: true, enum: Object.keys(strategies), description: `策略：${Object.entries(strategies).map(([k, s]) => `${k}=${s.label}`).join('，')}` },
      limit: { type: 'integer', description: '回看 K线条数（日线），默认 250（约 1 年）' },
      initial: { type: 'number', description: '初始资金，默认 100000' },
      fast: { type: 'integer', description: 'ma_cross 快线周期，默认 5' },
      slow: { type: 'integer', description: 'ma_cross 慢线周期，默认 20' },
      rsiLow: { type: 'integer', description: 'rsi_reversal 超卖阈值，默认 30' },
      rsiHigh: { type: 'integer', description: 'rsi_reversal 超买阈值，默认 70' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderBacktest(v) }] },
    execute: (args) => runOp('backtest', args, tables),
    presentCall: (a) => ({ card: 'generic', title: 'A股策略回测', rawInput: { symbol: a.symbol, strategy: a.strategy } }),
  }));

  // 14) 预警
  ctx.tools.register(defineTool({
    name: 'hitrading_alert',
    description: '管理预警规则：创建、查看、删除。规则可设价格/涨跌幅阈值（GUI 内提醒，见后续定时器）。',
    parameters: {
      action: { type: 'string', required: true, enum: ['create', 'list', 'delete'], description: 'create 创建 / list 查看 / delete 删除' },
      symbol: { type: 'string', description: '6 位 A股代码（create 时必填）' },
      condition: { type: 'string', enum: ['price_above', 'price_below', 'pct_above', 'pct_below'], description: '条件：price_above 高于价 / price_below 低于价 / pct_above 涨幅高于 / pct_below 涨幅低于' },
      value: { type: 'number', description: '阈值（价格元或涨跌幅%）' },
      id: { type: 'string', description: '创建时返回的规则 ID（delete 时必填）' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderAlerts(v) }] },
    execute: ({ action, symbol, condition, value, id }) => runOp(`alerts.${action}`, { symbol, condition, value, id }, tables),
    presentCall: (a) => ({ card: 'generic', title: '预警管理', rawInput: a }),
  }));

  // 15) 数据同步
  ctx.tools.register(defineTool({
    name: 'hitrading_sync',
    description: '数据同步（S3）：配置任意 S3 兼容存储（AWS S3/阿里云 OSS/腾讯云 COS/MinIO…）的 endpoint、bucket、prefix、AK/SK，把自选、模拟仓、预警等业务数据备份上云（latest 覆盖 + history 版本），或从云端恢复到本机（合并式恢复，写入前自动快照本地，可撤销）。',
    parameters: {
      action: { type: 'string', required: true, enum: ['config.get', 'config.set', 'test', 'push', 'pull', 'rollback'], description: 'config.get 查看配置 / config.set 保存配置 / test 测试连接 / push 上传备份 / pull 恢复（默认预览，apply:true 才写入）/ rollback 撤销最近一次恢复' },
      endpoint: { type: 'string', description: 'S3 兼容服务地址，如 https://s3.us-east-1.amazonaws.com 或 https://oss.cn-north-3.inspurcloudoss.com（config.set）' },
      bucket: { type: 'string', description: '桶名（config.set）' },
      prefix: { type: 'string', description: '桶内路径前缀，默认 hitrading（config.set）' },
      region: { type: 'string', description: '区域，如 cn-north-3 / us-east-1（config.set）' },
      accessKeyId: { type: 'string', description: 'AccessKey（config.set）' },
      secretAccessKey: { type: 'string', description: 'SecretKey（config.set；不传则沿用已保存的）' },
      clear: { type: 'boolean', description: 'config.set 时传 true 清空连接配置（含 SecretKey），回到未配置状态' },
      apply: { type: 'boolean', description: 'pull 时传 true 才真正写入本地（默认只预览差异）' },
      keepVersions: { type: 'boolean', description: 'push 时是否同时上传 history 版本副本，默认 true' },
    },
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: renderSync(v) }] },
    execute: (args) => {
      const { action, endpoint, bucket, prefix, region, accessKeyId, secretAccessKey, apply, keepVersions } = args;
      if (action === 'config.get') return runOp('sync.config.get', {}, tables);
      if (action === 'config.set') return runOp('sync.config.set', { endpoint, bucket, prefix, region, accessKeyId, secretAccessKey, clear: args.clear }, tables);
      if (action === 'test') return runOp('sync.test', {}, tables);
      if (action === 'push') return runOp('sync.push', { keepVersions }, tables);
      if (action === 'pull') return runOp('sync.pull', { apply }, tables);
      return runOp('sync.rollback', {}, tables);
    },
    presentCall: (a) => ({ card: 'generic', title: '数据同步（S3）', rawInput: { action: a.action, bucket: a.bucket } }),
  }));

  // 预警定时器：每 60s 检查启用中的规则（交易时段内）
  ctx.effect(() => {
    const inTradingHours = () => {
      const now = new Date();
      const day = now.getDay();
      if (day === 0 || day === 6) return false;
      const m = now.getHours() * 60 + now.getMinutes();
      return m >= 9 * 60 + 25 && m <= 15 * 60 + 5;
    };
    const check = async () => {
      if (!inTradingHours()) return;
      const enabled = [...tables.alerts.entries()].map(([, r]) => r).filter((r) => r.enabled);
      if (enabled.length === 0) return;
      try {
        const { quotes } = await getQuotes(normalizeSymbols([...new Set(enabled.map((r) => r.symbol))]));
        const qmap = new Map(quotes.map((q) => [q.code, q]));
        for (const r of enabled) {
          const q = qmap.get(r.symbol);
          if (!q || q.price == null) continue;
          let nowTriggered = false;
          if (r.condition === 'price_above') nowTriggered = q.price >= r.value;
          else if (r.condition === 'price_below') nowTriggered = q.price <= r.value;
          else if (r.condition === 'pct_above') nowTriggered = q.pctChange != null && q.pctChange >= r.value;
          else if (r.condition === 'pct_below') nowTriggered = q.pctChange != null && q.pctChange <= r.value;
          if (nowTriggered && !r.triggered) {
            await tables.alerts.update(r.id, (cur) => ({ ...cur, triggered: true, lastTriggeredAt: new Date().toISOString() }));
            ctx.logger.info(`[HiTrading] 预警触发：${r.name}(${r.symbol}) ${r.condition} ${r.value}`);
          } else if (!nowTriggered && r.triggered) {
            await tables.alerts.update(r.id, (cur) => ({ ...cur, triggered: false }));
          }
        }
      } catch (e) {
        ctx.logger.warn(`[HiTrading] 预警检查失败：${errMsg(e)}`);
      }
    };
    const dispose = ctx.std.timer.interval(() => { void check(); }, 60_000);
    void check();
    return dispose;
  });

  // 盘前竞价 9:25 定格采集：每 60s 检查一次北京时间，交易日 09:25~09:30 内尝试落库一次，
  // 快照已存在 / 非交易日 / 采集中均直接跳过；采集失败下一分钟自动重试。
  ctx.effect(() => {
    const bjNow = () => new Date(Date.now() + (8 * 60 + new Date().getTimezoneOffset()) * 60_000);
    const dispose = ctx.std.timer.interval(() => {
      const d = bjNow();
      if (d.getDay() === 0 || d.getDay() === 6) return;
      const m = d.getHours() * 60 + d.getMinutes();
      if (m < 9 * 60 + 25 || m > 9 * 60 + 30) return;
      void captureAuctionSnapshot(tables).then((r) => {
        if (r.ok) ctx.logger.info(`[HiTrading] 盘前竞价 9:25 定格快照已保存：${r.date}（${r.count} 只）`);
        else if (r.reason !== 'exists' && r.reason !== 'inflight' && r.reason !== 'not-trading-day') {
          ctx.logger.warn(`[HiTrading] 盘前竞价快照采集失败：${r.reason}`);
        }
      }).catch((e) => ctx.logger.warn(`[HiTrading] 盘前竞价快照采集异常：${errMsg(e)}`));
    }, 60_000);
    return dispose;
  });

  // 模拟仓每日盈亏：交易日 15:00 后每 60s 检查一次，当日无记录则自动记录账户快照
  // （已有记录跳过，不覆盖手动记录；进程 15:00 前离线、收盘后启动也能补记当日收盘快照）。
  ctx.effect(() => {
    const bjNow = () => new Date(Date.now() + (8 * 60 + new Date().getTimezoneOffset()) * 60_000);
    const dispose = ctx.std.timer.interval(() => {
      const d = bjNow();
      if (d.getDay() === 0 || d.getDay() === 6) return;
      if (d.getHours() * 60 + d.getMinutes() < 15 * 60) return;
      void captureDailyPnlAuto(tables).then((r) => {
        if (r.ok) ctx.logger.info(`[HiTrading] 模拟仓每日盈亏已记录：${r.record.date} 当日盈亏 ${r.record.totalDayPnl}（总资产 ${r.record.totalAssets}）`);
      }).catch((e) => ctx.logger.warn(`[HiTrading] 模拟仓每日盈亏记录失败：${errMsg(e)}`));
    }, 60_000);
    return dispose;
  });

  // 模拟仓盘中盈亏采样：交易日 9:25–11:30、13:00–15:00（闭区间）每 60s 检查一次，按分钟幂等落盘。
  // 午休（11:31–12:59，分钟 691–779）不采样，保留 11:30 午盘收盘点与 15:00 收盘点。
  ctx.effect(() => {
    const bjNow = () => new Date(Date.now() + (8 * 60 + new Date().getTimezoneOffset()) * 60_000);
    const dispose = ctx.std.timer.interval(() => {
      const d = bjNow();
      if (d.getDay() === 0 || d.getDay() === 6) return;
      const m = d.getHours() * 60 + d.getMinutes();
      if (m < 9 * 60 + 25 || m > 15 * 60) return;
      if (m > 11 * 60 + 30 && m < 13 * 60) return; // 午休（11:31–12:59）不采样，保留 11:30
      void captureIntradayPnl(tables).then((r) => {
        if (r.ok) ctx.logger.info(`[HiTrading] 模拟仓盘中盈亏采样：${r.point.date} ${r.point.t} 当日盈亏 ${r.point.totalDayPnl}`);
      }).catch((e) => ctx.logger.warn(`[HiTrading] 模拟仓盘中采样失败：${errMsg(e)}`));
    }, 60_000);
    return dispose;
  });

  // ---------- 独立 HTTP 服务：可启停的托管 ----------
  const SERVICE_PORT = Number(process.env.HITRADING_PORT || 8099);
  let svcChild = null;
  let svcStartedAt = null;
  let svcLastExit = null;

  const relayStream = (stream, level) => {
    if (!stream) return;
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      for (const line of String(chunk).split('\n')) {
        const text = line.trim();
        if (text) ctx.logger[level](`[HiTrading·服务] ${text}`);
      }
    });
  };

  function svcSpawn() {
    if (svcChild && svcChild.exitCode === null && !svcChild.killed) return;
    try {
      const c = spawn(process.execPath, [SERVER_PATH], {
        env: { ...process.env, HITRADING_PARENT_PID: String(process.pid) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      svcChild = c;
      svcStartedAt = new Date().toISOString();
      relayStream(c.stdout, 'info');
      relayStream(c.stderr, 'warn');
      c.on('error', (e) => ctx.logger.warn(`[HiTrading] 外部 HTTP 服务错误：${errMsg(e)}`));
      c.on('exit', (code) => {
        svcLastExit = { code, at: new Date().toISOString() };
        if (svcChild === c) svcChild = null;
        ctx.logger.warn(`[HiTrading] 外部 HTTP 服务已退出（code=${code}）。`);
      });
    } catch (e) {
      ctx.logger.warn(`[HiTrading] 外部 HTTP 服务启动失败：${errMsg(e)}`);
    }
  }

  function svcKill() {
    const c = svcChild;
    svcChild = null;
    if (c) {
      try { c.kill(); } catch { /* 已退出 */ }
    }
  }

  async function svcProbe() {
    try {
      const res = await fetch(`http://127.0.0.1:${SERVICE_PORT}/health`, { signal: AbortSignal.timeout(800) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function svcStatus() {
    const up = await svcProbe();
    return {
      version: VERSION,
      port: SERVICE_PORT,
      running: up,
      managed: !!(svcChild && svcChild.exitCode === null && !svcChild.killed),
      pid: svcChild && svcChild.exitCode === null ? svcChild.pid : null,
      startedAt: svcStartedAt,
      lastExit: svcLastExit,
    };
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // 插件加载即启动；卸载即关闭
  ctx.effect(() => {
    svcSpawn();
    return () => svcKill();
  });

  // 服务控制：供面板按钮调用（也走同一条 /api/hitrading 路由）
  const serviceOps = {
    'service.status': async () => svcStatus(),
    'service.start': async () => {
      if (await svcProbe()) return { ...(await svcStatus()), message: '服务已在运行' };
      svcSpawn();
      await wait(900);
      return { ...(await svcStatus()), message: '已启动' };
    },
    'service.stop': async () => {
      if (!(svcChild && svcChild.exitCode === null)) {
        const up = await svcProbe();
        return { ...(await svcStatus()), stopped: !up, message: up ? '该服务非插件启动，无法停止' : '服务未运行' };
      }
      svcKill();
      await wait(400);
      return { ...(await svcStatus()), stopped: true, message: '已停止' };
    },
    'service.restart': async () => {
      svcKill();
      await wait(400);
      svcSpawn();
      await wait(900);
      return { ...(await svcStatus()), message: '已重启' };
    },
  };
}
