// 数据同步：把 hitrading 的业务数据表序列化为 JSON 上传 S3（或从 S3 恢复）。
// 设计要点：
//  - 只同步业务数据（SYNC_TABLES），不含缓存表（powerful/auction 是按日缓存，含着也无妨但体积大，
//    默认跳过，用户可通过 tables 参数指定）。
//  - 上传两份：<prefix>/hitrading-data.json（覆盖式最新）与 <prefix>/history/hitrading-<date>-<time>.json（按次版本）。
//  - 恢复默认 dryRun：逐表对比本地与云端记录数，返回预览；apply=true 才真正写入本地（先写 sync 表保存
//    的配置，恢复前会先在本地做一次全量 JSON 快照备份到 sync 表，便于撤销）。
//  - 凭据存储在本地 sync 表（key='config'），返回给 GUI/Agent 时 sk 永远掩码。
import { s3Put, s3Get, s3Probe } from './s3.js';

const pad2 = (n) => String(n).padStart(2, '0');
/** 北京时间（不依赖宿主时区）。 */
function bjNow() {
  return new Date(Date.now() + (8 * 60 + new Date().getTimezoneOffset()) * 60_000);
}
/** 北京时间 {date:'YYYY-MM-DD', time:'HH:mm:ss'}。 */
function bjStamp() {
  const d = bjNow();
  return { date: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`, time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` };
}

/** 默认同步的表（业务数据）。缓存类表用 tables 参数显式指定才带。 */
export const SYNC_TABLES = ['watchlist', 'positions', 'cash', 'trades', 'daily', 'intraday', 'alerts', 'weibo'];
/** 可选扩展表（缓存类，体积大）。 */
export const OPTIONAL_TABLES = ['auction', 'powerful'];
export const SYNC_CONFIG_KEY = 'config';
export const SYNC_BACKUP_KEY = 'pre-restore-backup';

/** 掩码 sk：只露前 4 后 4。 */
export function maskSecret(sk) {
  const s = String(sk || '');
  if (s.length <= 8) return s ? '****' : '';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

/** 读取同步配置（内部用，sk 明文）。 */
export function getConfig(tables) {
  try { return tables.sync?.get(SYNC_CONFIG_KEY) || null; } catch { return null; }
}

/** 保存同步配置。 */
export function setConfig(tables, cfg) {
  const clean = {
    endpoint: String(cfg.endpoint || '').trim(),
    bucket: String(cfg.bucket || '').trim(),
    prefix: String(cfg.prefix || 'hitrading').trim(),
    region: String(cfg.region || '').trim(),
    accessKeyId: String(cfg.accessKeyId || '').trim(),
    secretAccessKey: String(cfg.secretAccessKey || '').trim(),
  };
  if (!clean.endpoint) throw new Error('缺少 endpoint（如 https://oss.cn-north-3.inspurcloudoss.com 或 https://s3.cn-north-1.amazonaws.com.cn）');
  if (!clean.bucket) throw new Error('缺少 bucket');
  if (!clean.accessKeyId || !clean.secretAccessKey) throw new Error('缺少 AccessKey / SecretKey');
  tables.sync.put(SYNC_CONFIG_KEY, clean);
  return { ...clean, secretAccessKey: maskSecret(clean.secretAccessKey) };
}

/** 供 GUI/Agent 展示的配置（sk 掩码）。 */
export function safeConfig(tables) {
  const cfg = getConfig(tables);
  if (!cfg) return null;
  return { ...cfg, secretAccessKey: maskSecret(cfg.secretAccessKey), configured: true };
}

function resolveTables(names) {
  const list = [...new Set(names)].filter((n) => [...SYNC_TABLES, ...OPTIONAL_TABLES].includes(n));
  if (!list.length) throw new Error(`tables 需在 ${[...SYNC_TABLES, ...OPTIONAL_TABLES].join('/')} 中选择`);
  return list;
}

/** 导出负载：{meta, data:{table:[[key,value],...]}}。 */
export function exportPayload(tables, names) {
  const list = resolveTables(names);
  const data = {};
  for (const t of list) data[t] = tables[t].entries();
  return {
    meta: {
      app: 'hitrading', schema: 1, exportedAt: new Date().toISOString(),
      tables: Object.fromEntries(list.map((t) => [t, data[t].length])),
    },
    data,
  };
}

/** 上传备份。返回 {key, bytes, tables, versionKey}。 */
export async function pushBackup(tables, { tables: tableNames, keepVersions = true } = {}) {
  const cfg = getConfig(tables);
  if (!cfg) throw new Error('尚未配置 S3 连接，请先设置 endpoint/bucket/AK/SK');
  const names = tableNames?.length ? tableNames : SYNC_TABLES;
  const payload = exportPayload(tables, names);
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const bj = bjStamp();
  const dateStr = bj.date.replaceAll('-', '');
  const timeStr = bj.time.replaceAll(':', '').slice(0, 4);
  // 注意：prefix 由 s3 层统一拼接（s3Put/s3Get 的 cfg.prefix），这里只给桶内相对 key
  const latestKey = 'hitrading-data.json';
  await s3Put(cfg, latestKey, body);
  let versionKey = null;
  if (keepVersions) {
    versionKey = `history/hitrading-${dateStr}-${timeStr}.json`;
    await s3Put(cfg, versionKey, body);
  }
  tables.sync.put('last-push', { at: new Date().toISOString(), key: latestKey, versionKey, bytes: body.length, tables: payload.meta.tables });
  return { key: latestKey, versionKey, bytes: body.length, tables: payload.meta.tables };
}

/** 从云端拉取负载（不写本地）。 */
export async function fetchRemote(tables) {
  const cfg = getConfig(tables);
  if (!cfg) throw new Error('尚未配置 S3 连接');
  const buf = await s3Get(cfg, 'hitrading-data.json');
  let payload;
  try { payload = JSON.parse(buf.toString('utf8')); } catch { throw new Error('云端文件不是合法 JSON（可能上传了错误内容）'); }
  if (payload?.meta?.app !== 'hitrading' || !payload.data) throw new Error('云端文件不是 hitrading 备份（meta.app != hitrading）');
  return payload;
}

/** 恢复预览/执行。apply=false 只对比；apply=true 先本地快照再写入。 */
export async function pullBackup(tables, { apply = false, tables: tableNames } = {}) {
  const remote = await fetchRemote(tables);
  const list = tableNames?.length ? resolveTables(tableNames) : Object.keys(remote.data).filter((t) => [...SYNC_TABLES, ...OPTIONAL_TABLES].includes(t));
  const plan = list.map((t) => {
    const remoteRows = remote.data[t] || [];
    const localRows = tables[t] ? tables[t].entries() : [];
    const remoteKeys = new Set(remoteRows.map(([k]) => k));
    const localKeys = new Set(localRows.map(([k]) => k));
    return {
      table: t,
      remoteCount: remoteRows.length,
      localCount: localRows.length,
      toAdd: remoteRows.filter(([k]) => !localKeys.has(k)).length,
      toUpdate: remoteRows.filter(([k]) => localKeys.has(k)).length,
      localOnly: localRows.filter(([k]) => !remoteKeys.has(k)).length,
    };
  });
  if (!apply) return { dryRun: true, exportedAt: remote.meta.exportedAt, plan, note: '预览模式，未写入本地。确认后传 apply:true 执行恢复。' };
  // 恢复前本地全量快照（存 sync 表，供撤销）
  const snapshot = {};
  for (const t of list) snapshot[t] = tables[t].entries();
  tables.sync.put(SYNC_BACKUP_KEY, { at: new Date().toISOString(), tables: list, snapshot });
  const written = {};
  for (const t of list) {
    const rows = remote.data[t] || [];
    for (const [k, v] of rows) tables[t].put(k, v);
    written[t] = rows.length;
  }
  tables.sync.put('last-pull', { at: new Date().toISOString(), tables: written, restoredFrom: remote.meta.exportedAt });
  return { applied: true, exportedAt: remote.meta.exportedAt, written, plan, note: '恢复完成。恢复前的本地数据已快照保存（sync 表 pre-restore-backup），可用 op sync.rollback 撤销。' };
}

/** 撤销上一次恢复。 */
export async function rollbackRestore(tables) {
  const bk = tables.sync?.get(SYNC_BACKUP_KEY);
  if (!bk) throw new Error('没有可撤销的恢复记录');
  const written = {};
  for (const [t, rows] of Object.entries(bk.snapshot)) {
    for (const [k] of tables[t].entries()) tables[t].delete(k); // 清空当前表再回灌快照
    for (const [k, v] of rows) tables[t].put(k, v);
    written[t] = rows.length;
  }
  tables.sync.delete(SYNC_BACKUP_KEY);
  return { rolledBack: true, tables: written, note: '已恢复到 pull 之前的状态' };
}

/** 测试连接。 */
export async function testConnection(tables, override = null) {
  const cfg = override ? override : getConfig(tables);
  if (!cfg) throw new Error('尚未配置 S3 连接');
  const r = await s3Probe(cfg);
  return { ...r, region: cfg.region };
}

// —— ops 入口（runOp 的 case 'sync.*' 调用这些） ——

export function syncConfigGet(tables) {
  return { config: safeConfig(tables), lastPush: tables.sync?.get('last-push') ?? null, lastPull: tables.sync?.get('last-pull') ?? null, syncTables: SYNC_TABLES, optionalTables: OPTIONAL_TABLES };
}

export function syncConfigSet(tables, args = {}) {
  // clear:true 清空配置（含 SecretKey），回到未配置状态
  if (args && args.clear) {
    tables.sync.delete(SYNC_CONFIG_KEY);
    tables.sync.delete('last-push');
    tables.sync.delete('last-pull');
    return { config: null, lastPush: null, lastPull: null, note: '已清除连接配置' };
  }
  // 未传 sk 时保留旧 sk（GUI 掩码回传场景）
  let effective = args;
  if (args && !args.secretAccessKey) {
    const old = getConfig(tables);
    if (old) effective = { ...args, secretAccessKey: old.secretAccessKey };
  }
  const saved = setConfig(tables, effective);
  return { config: saved, note: '已保存（SecretKey 已掩码存储）' };
}

export async function syncTest(tables, args = {}) {
  const r = await testConnection(tables, args.config || null);
  return { ...r, note: '连接成功' };
}

export async function syncPush(tables, args = {}) {
  return pushBackup(tables, { tables: args.tables, keepVersions: args.keepVersions !== false });
}

export async function syncPull(tables, args = {}) {
  return pullBackup(tables, { apply: !!args.apply, tables: args.tables });
}

export async function syncRollback(tables) {
  return rollbackRestore(tables);
}
