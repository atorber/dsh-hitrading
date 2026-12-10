// 只读预演：对比「现口径（每笔卖出立即结算）」与「清仓时整体兑现（Σ卖−Σ买）」的持仓周期盈亏。
// 直接读 hitrading.db，不写任何数据。用法：node scripts/preview-cycle-fix.mjs
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dbPath = process.env.DSH_HOME
  ? join(process.env.DSH_HOME, 'storages', 'hitrading.db')
  : join(homedir(), '.dsh', 'storages', 'hitrading.db');

const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db.prepare("SELECT value FROM hitrading_kv WHERE table_name = 'trades'").all();
const trades = rows.map((r) => JSON.parse(r.value)).filter((t) => t && t.symbol)
  .sort((a, b) => (a.time < b.time ? -1 : 1));
db.close();

console.log(`共 ${trades.length} 笔成交，数据源：${dbPath}\n`);

// 两种口径并行重放
function replay(trades) {
  const st = new Map();
  const cycles = [];
  for (const t of trades) {
    const cur = st.get(t.symbol) || { shares: 0, buySum: 0, sellSum: 0, realizedOld: 0, openedAt: null };
    if (t.side === 'buy') {
      if (!cur.shares) cur.openedAt = t.time;
      cur.shares += t.shares || 0;
      cur.buySum += t.amount || 0;
    } else {
      const sh = t.shares || 0;
      // 旧口径：按卖出时点摊薄成本立即结算
      const avgOld = cur.shares > 0 ? (cur.buySum - cur.sellSum) / cur.shares : 0;
      cur.realizedOld += (t.amount || 0) - avgOld * sh;
      cur.sellSum += t.amount || 0;
      cur.shares -= sh;
      if (cur.shares <= 1e-9) {
        cycles.push({
          symbol: t.symbol,
          name: t.name || t.symbol,
          openedAt: cur.openedAt,
          closedAt: t.time,
          buySum: +cur.buySum.toFixed(2),
          sellSum: +cur.sellSum.toFixed(2),
          oldPnl: +cur.realizedOld.toFixed(2),
          newPnl: +(cur.sellSum - cur.buySum).toFixed(2),
        });
        cur.shares = 0; cur.buySum = 0; cur.sellSum = 0; cur.realizedOld = 0; cur.openedAt = null;
      }
    }
    st.set(t.symbol, cur);
  }
  const open = [...st.entries()].filter(([, v]) => v.shares > 0).map(([code, v]) => ({
    code, shares: v.shares, buySum: +v.buySum.toFixed(2), sellSum: +v.sellSum.toFixed(2),
    dilutedCost: +((v.buySum - v.sellSum) / v.shares).toFixed(4),
  }));
  return { cycles, open };
}

const { cycles, open } = replay(trades);

const pad = (s, n) => String(s).padEnd(n);
const padl = (s, n) => String(s).padStart(n);

console.log('=== 已清仓周期：新旧口径对比 ===');
console.log(pad('代码', 8) + pad('名称', 12) + pad('清仓时间', 18) + padl('累计买', 11) + padl('累计卖', 11) + padl('旧口径', 12) + padl('新口径', 12) + padl('差额', 12));
let sumOld = 0, sumNew = 0;
for (const c of cycles) {
  sumOld += c.oldPnl; sumNew += c.newPnl;
  console.log(pad(c.symbol, 8) + pad(c.name, 12) + pad(c.closedAt.slice(0, 16), 18)
    + padl(c.buySum.toFixed(2), 11) + padl(c.sellSum.toFixed(2), 11)
    + padl(c.oldPnl.toFixed(2), 12) + padl(c.newPnl.toFixed(2), 12)
    + padl((c.newPnl - c.oldPnl).toFixed(2), 12));
}
console.log(pad('合计', 8) + pad('', 12) + pad('', 18) + padl('', 11) + padl('', 11) + padl(sumOld.toFixed(2), 12) + padl(sumNew.toFixed(2), 12) + padl((sumNew - sumOld).toFixed(2), 12));

console.log('\n=== 仍持仓（新口径下成本价 = (买入总额 − 卖出回款)/股数，与旧口径相同，不受影响）===');
for (const o of open) {
  console.log(`${pad(o.code, 8)} 持股 ${o.shares}  买入 ${o.buySum}  回款 ${o.sellSum}  摊薄成本 ${o.dilutedCost}`);
}

console.log('\n=== 关键校验 ===');
const s820 = cycles.filter((c) => c.symbol === '688820').pop();
if (s820) console.log(`688820 旧口径 ${s820.oldPnl} → 新口径 ${s820.newPnl}（应等于 +1454）`);
console.log(`全部周期已实现净额：旧 ${sumOld.toFixed(2)} → 新 ${sumNew.toFixed(2)}`);
