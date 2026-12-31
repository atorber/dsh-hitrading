window.__ModuleLoader__.load({
  id: '@atorber/hitrading',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const NS = 'hitrading';
    const PANEL_ID = 'hitrading';

    // 只读操作：返回前的相同请求合并为一次，避免同一页面内重复占用数据源额度（写操作不合并）
    const READ_OPS = new Set([
      'portfolio.list', 'portfolio.trades', 'portfolio.daypnl', 'portfolio.intraday', 'watchlist.list',
      'quote', 'kline', 'analysis', 'screen', 'energy', 'energyIntraday', 'powerful', 'limitup', 'auction',
      'news', 'weibo', 'weibo.task', 'weibo.model.options', 'weibo.model.get', 'alerts.list', 'sync.config.get',
    ]);
    const inflight = new Map();
    async function api(op, args = {}) {
      if (!READ_OPS.has(op)) return request(op, args);
      const key = `${op}:${JSON.stringify(args)}`;
      const running = inflight.get(key);
      if (running) return running;
      const job = request(op, args).finally(() => { if (inflight.get(key) === job) inflight.delete(key); });
      inflight.set(key, job);
      return job;
    }

    async function request(op, args) {
      const res = await fetch('/api/hitrading', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ op, args }),
      });
      let data;
      try { data = await res.json(); } catch { data = {}; }
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      return data.value;
    }

    const fmt = (n) => (n == null ? '-' : n);
    // UTC ISO → 北京时间字符串：流水/预警/同步等记录按 UTC ISO 存储（数据口径正确），
    // 展示层统一转北京时间；end/start 控制截取（紧凑格式传 (16, 5) 得 'MM-DD HH:mm'）。
    const bjStamp = (iso, end = 19, start = 0) => {
      const t = new Date(iso ?? '').getTime();
      if (!Number.isFinite(t)) return '';
      return new Date(t + 8 * 3600_000).toISOString().slice(start, end).replace('T', ' ');
    };

    const CSS = `
/* ===== HiTrading 控制台设计系统（专业终端风格）===== */
/* 骨架 */
.htx-page{box-sizing:border-box;width:100%;height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-size:13px;line-height:1.6}
.htx-head{flex:none;display:flex;align-items:center;gap:10px;padding:10px 16px;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.htx-title{margin:0;font-size:15px;font-weight:650;line-height:22px;letter-spacing:.01em}
.htx-sub{color:var(--dsw-alias-label-tertiary);font-size:11.5px;line-height:18px}
.htx-body{flex:1;min-height:0;overflow:auto;padding:14px 16px 32px;position:relative;scrollbar-gutter:stable}

/* Tabs：工作区在左、参考在右（弱化 + 分隔线） */
.htx-tabs{flex:none;display:flex;align-items:center;gap:2px;padding:0 12px;border-bottom:.5px solid var(--dsw-alias-border-l3);overflow-x:auto;scrollbar-width:none}
.htx-tab{flex:none;padding:7px 12px;border:none;border-bottom:2px solid transparent;background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;line-height:18px;cursor:pointer;white-space:nowrap;transition:color .12s}
.htx-tab:hover{color:var(--dsw-alias-label-primary)}
.htx-tab[aria-selected=true]{color:var(--dsw-alias-state-business-primary);border-bottom-color:var(--dsw-alias-state-business-primary);font-weight:600}
.htx-tabRef{color:var(--dsw-alias-label-tertiary);font-size:12px}
.htx-tabRef[aria-selected=true]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-border-l3);font-weight:600}
.htx-tabsRule{flex:none;width:1px;height:16px;margin:0 8px;background:var(--dsw-alias-border-l3)}
.htx-tabsGap{flex:1}

/* 工具栏：带字段标签的专业筛选器 */
.htx-toolbar{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end;padding:10px 12px;margin-bottom:12px;border:1px solid var(--dsw-alias-border-l3);border-radius:12px;background:var(--dsw-specific-sidebar-fill)}
.htx-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.htx-fieldLabel{font-size:10.5px;font-weight:600;letter-spacing:.05em;color:var(--dsw-alias-label-tertiary);line-height:14px;white-space:nowrap}
.htx-toolbarSep{align-self:stretch;width:1px;background:var(--dsw-alias-border-l3);margin:0 2px}
.htx-meta{margin-left:auto;font-size:11.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;align-self:center}
.htx-metaWarn{color:var(--dsw-alias-state-warn-primary);font-weight:600}
.htx-refresh{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:0 0;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12.5px;line-height:1;padding:0;cursor:pointer;align-self:center}
.htx-refresh:hover{color:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 6%,transparent)}
.htx-refreshIcon{display:inline-block;line-height:1}
.htx-refreshOn .htx-refreshIcon{animation:htxSpin .8s linear infinite}
@keyframes htxSpin{to{transform:rotate(360deg)}}
.htx-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}

/* 控件 */
.htx-input{box-sizing:border-box;height:30px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;outline:none;transition:border-color .12s}
.htx-input:focus{border-color:var(--dsw-alias-state-business-primary)}
.htx-input::placeholder{color:var(--dsw-alias-label-caption)}
.htx-stepper{display:inline-flex;align-items:stretch;height:30px;border:.5px solid var(--dsw-alias-border-l3);border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-base);transition:border-color .12s}
.htx-stepper:focus-within{border-color:var(--dsw-alias-state-business-primary)}
.htx-stepBtn{flex:none;width:26px;border:none;background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:1;cursor:pointer;padding:0;display:inline-flex;align-items:center;justify-content:center;transition:background-color .1s,color .1s}
.htx-stepBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.htx-stepBtn:disabled{opacity:.35;cursor:default}
.htx-stepInput{box-sizing:border-box;width:68px;height:100%;padding:0 6px;border:none;border-left:.5px solid var(--dsw-alias-border-l3);border-right:.5px solid var(--dsw-alias-border-l3);background:0 0;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;text-align:right;font-variant-numeric:tabular-nums;outline:none}
.htx-stepInput::placeholder{color:var(--dsw-alias-label-caption)}
.htx-btn{height:30px;padding:0 14px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer;transition:background-color .1s}
.htx-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.htx-btn:disabled{opacity:.45;cursor:default}
.htx-btnPrimary{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.htx-btnPrimary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.htx-btnDanger{color:var(--dsw-alias-state-error-primary)}
.htx-btnOk{color:var(--dsw-alias-state-success-primary,#1a7f37);border-color:var(--dsw-alias-state-success-primary,#1a7f37)}
.htx-btnDim{color:var(--dsw-alias-label-tertiary)}
.htx-btnSm{height:24px;padding:0 9px;font-size:11.5px;border-radius:7px}
.htx-btnAccent{color:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent)}
.htx-syncForm{display:grid;grid-template-columns:repeat(2,minmax(220px,1fr));gap:10px 16px;margin:10px 0}
.htx-syncField{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.htx-syncField .htx-input{width:100%}
.htx-syncBtns{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;margin-top:2px}
.htx-syncResult{margin:8px 0 0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-secondary);font-size:12px;white-space:pre-wrap;word-break:break-all}
.htx-syncErr{color:var(--dsw-alias-state-error-primary)}
.htx-syncState{margin-top:8px;font-size:12px;color:var(--dsw-alias-label-tertiary);display:grid;gap:2px}
.htx-btnAccent:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);border-color:var(--dsw-alias-state-business-primary)}
.htx-rowBtns{display:inline-flex;gap:5px;white-space:nowrap}
.htx-intent{display:inline-flex;align-items:center;gap:6px;padding:3px 8px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-interactive-bg-hover);font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.htx-intentX{border:none;background:0 0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1;cursor:pointer;padding:0 2px}
.htx-intentX:hover{color:var(--dsw-alias-label-primary)}
.htx-seg{display:inline-flex;border:.5px solid var(--dsw-alias-border-l3);border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-base)}
.htx-segBtn{height:28px;padding:0 13px;border:none;background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.htx-segBtn+.htx-segBtn{border-left:.5px solid var(--dsw-alias-border-l3)}
.htx-segBtn[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);font-weight:600}

/* 表格：数字右对齐 + 等宽数字 */
.htx-table{width:100%;border-collapse:collapse;font-size:12px}
.htx-table th{position:sticky;top:0;background:var(--dsw-alias-bg-base);text-align:left;vertical-align:middle;font-size:11px;font-weight:600;color:var(--dsw-alias-label-tertiary);padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);white-space:nowrap;z-index:1}
.htx-table td{padding:5px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);white-space:nowrap;vertical-align:middle;font-variant-numeric:tabular-nums}
.htx-table tbody tr:hover td{background:var(--dsw-alias-interactive-bg-hover)}
.htx-num{text-align:right}
.htx-table th.htx-num{text-align:right}
.htx-table th.htx-num+th:not(.htx-num),.htx-table td.htx-num+td:not(.htx-num){padding-left:20px}
.htx-up{color:var(--dsw-alias-state-error-primary)}
.htx-down{color:var(--dsw-alias-state-success-primary)}

/* 指标条 */
.htx-metrics{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:8px;margin-bottom:12px}
.htx-metric{border:1px solid var(--dsw-alias-border-l3);border-radius:10px;padding:8px 11px}
.htx-metricLabel{color:var(--dsw-alias-label-tertiary);font-size:10.5px;font-weight:600;letter-spacing:.05em;margin:0 0 2px;line-height:14px}
.htx-metricValue{margin:0;font-size:15px;font-weight:650;font-variant-numeric:tabular-nums;line-height:22px}

/* 全局 toast */
.htx-toasts{position:absolute;top:8px;right:16px;z-index:30;display:flex;flex-direction:column;gap:6px;pointer-events:none;max-width:min(420px,80%)}
.htx-toast{padding:8px 12px;border-radius:10px;font-size:12px;line-height:1.5;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-elevated,var(--dsw-alias-bg-base));box-shadow:0 4px 16px rgba(0,0,0,.14)}
.htx-toast-ok{color:var(--dsw-alias-state-success-primary)}
.htx-toast-warn{color:var(--dsw-alias-state-warn-primary)}
.htx-toast-error{color:var(--dsw-alias-state-error-primary)}

/* 旧版行内 toast（过渡保留） */
.htx-toastInline{margin:0 0 12px;padding:8px 12px;border-radius:8px;font-size:12px;line-height:1.6;border:1px solid var(--dsw-alias-border-l3)}

/* 标签编辑器（chips + 候选 + 输入） */
.htx-tagEd{display:flex;flex-direction:column;gap:7px;width:286px;max-width:100%;box-sizing:border-box;overflow:visible}
/* 浮层模式：固定定位，脱离表格单元格，避免行高重排与裁切 */
.htx-tagEdBox{position:fixed;z-index:56;width:304px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l3);border-radius:10px;padding:10px;background:var(--dsw-alias-bg-elevated,var(--dsw-alias-bg-base));box-shadow:0 16px 40px rgba(0,0,0,.22)}
.htx-tagPopMask{position:fixed;inset:0;z-index:55;background:0 0}
.htx-tagChip{display:inline-flex;align-items:center;gap:3px;height:19px;padding:0 3px 0 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);color:var(--dsw-alias-state-business-primary);font-size:10.5px;line-height:1;cursor:pointer}
.htx-tagChip:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent)}
.htx-tagChipX{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border:none;border-radius:999px;background:0 0;color:inherit;font-size:11px;line-height:1;cursor:pointer;padding:0;opacity:.55}
.htx-tagChipX:hover{opacity:1;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 25%,transparent)}
.htx-tagEdRow{display:flex;flex-wrap:wrap;gap:4px;align-items:center;min-height:24px}
.htx-tagSel{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 4px 0 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);color:var(--dsw-alias-state-business-primary);font-size:10.5px;line-height:1}
.htx-tagSelX{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border:none;border-radius:999px;background:0 0;color:inherit;font-size:11px;line-height:1;cursor:pointer;padding:0}
.htx-tagSelX:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 25%,transparent)}
.htx-tagEdInput{box-sizing:border-box;flex:1;min-width:110px;height:24px;padding:0 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;outline:none}
.htx-tagEdInput:focus{border-color:var(--dsw-alias-state-business-primary)}
.htx-tagEdCands{display:flex;flex-wrap:wrap;gap:4px;align-items:center;min-width:0}
.htx-tagEdCandsLabel{font-size:10px;color:var(--dsw-alias-label-tertiary);margin-right:2px;flex:none}
/* 已有标签候选：自适应宽度的胶囊（不是圆形按钮），避免文字溢出重叠 */
.htx-tagCand{display:inline-flex;align-items:center;height:19px;max-width:100%;padding:0 8px;box-sizing:border-box;border:1px dashed var(--dsw-alias-border-l3);border-radius:999px;background:0 0;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:10.5px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;flex:0 1 auto;min-width:0}
.htx-tagCand:hover{color:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent)}
.htx-tagEdBtns{display:flex;gap:6px;justify-content:flex-end}

/* 表头列筛选（多选菜单） */
.htx-thCell{display:inline-flex;align-items:center;gap:5px;vertical-align:middle}
.htx-thFilter{position:relative;display:inline-flex}
.htx-filterBtn{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border:1px solid transparent;border-radius:5px;background:0 0;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:1;cursor:pointer;padding:0}
.htx-filterBtn:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l3)}
.htx-filterOn{color:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent)}
.htx-filterMenu{position:absolute;top:calc(100% + 4px);left:0;z-index:50;min-width:170px;max-width:260px;max-height:300px;overflow:auto;border:1px solid var(--dsw-alias-border-l3);border-radius:10px;background:var(--dsw-alias-bg-elevated,var(--dsw-alias-bg-base));box-shadow:0 10px 28px rgba(0,0,0,.18);padding:4px}
.htx-filterBar{display:flex;gap:6px;align-items:center;padding:4px 6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);margin-bottom:4px}
.htx-filterCount{font-size:10.5px;color:var(--dsw-alias-label-tertiary);margin-left:auto}
.htx-filterItem{display:flex;gap:8px;align-items:center;padding:5px 8px;border-radius:7px;font-size:12px;cursor:pointer;color:var(--dsw-alias-label-primary)}
.htx-filterItem:hover{background:var(--dsw-alias-interactive-bg-hover)}
.htx-filterItem input{accent-color:var(--dsw-alias-state-business-primary)}
.htx-filterItemLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* 可排序表头 */
.htx-thBtn{display:inline-flex;align-items:center;gap:3px;vertical-align:middle;border:none;background:0 0;padding:0;font:inherit;font-size:11px;font-weight:600;color:inherit;cursor:pointer;white-space:nowrap}
.htx-thBtn:hover{color:var(--dsw-alias-label-primary)}
.htx-thArrow{font-size:9px;line-height:1;color:var(--dsw-alias-label-tertiary)}
.htx-thArrowOn{color:var(--dsw-alias-state-business-primary)}

/* 搜索建议下拉 */
.htx-sugWrap{position:relative;display:flex;flex-direction:column}
.htx-sug{position:absolute;top:calc(100% + 4px);left:0;z-index:40;min-width:300px;max-width:380px;max-height:288px;overflow:auto;border:1px solid var(--dsw-alias-border-l3);border-radius:10px;background:var(--dsw-alias-bg-elevated,var(--dsw-alias-bg-base));box-shadow:0 10px 28px rgba(0,0,0,.18);padding:4px}
.htx-sugItem{display:flex;align-items:center;gap:10px;width:100%;padding:6px 10px;border:none;border-radius:8px;background:0 0;font:inherit;font-size:12px;line-height:1.5;text-align:left;cursor:pointer;color:var(--dsw-alias-label-primary)}
.htx-sugItem:hover,.htx-sugOn{background:var(--dsw-alias-interactive-bg-hover)}
.htx-sugCode{font-weight:650;font-variant-numeric:tabular-nums;color:var(--dsw-alias-state-business-primary);min-width:52px}
.htx-sugName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.htx-sugBadge{flex:none;font-size:10px;line-height:1;padding:2px 7px;color:var(--dsw-alias-label-tertiary);border:1px solid var(--dsw-alias-border-l3);border-radius:999px}
.htx-sugMeta{flex:none;font-size:10.5px;color:var(--dsw-alias-label-tertiary)}

/* 标签 chip */
.htx-tags{display:flex;flex-wrap:wrap;gap:4px;max-width:230px}
.htx-tag{display:inline-flex;align-items:center;height:18px;padding:0 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);color:var(--dsw-alias-state-business-primary);font-size:10.5px;line-height:1;white-space:nowrap;cursor:pointer}
.htx-tag:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent)}
.htx-tagOn{border-color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent)}
.htx-tagAdd{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:1px dashed var(--dsw-alias-border-l3);border-radius:999px;background:0 0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1;cursor:pointer}
.htx-tagAdd:hover{color:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary)}
.htx-tagCloud{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 12px}
.htx-tagCloudLabel{color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:600;letter-spacing:.05em}
.htx-chipRow{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 12px}

/* 状态反馈 */
.htx-empty{padding:36px 20px;text-align:center;color:var(--dsw-alias-label-tertiary)}
.htx-emptyTitle{margin:0;font-size:13px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.htx-emptyHint{margin:4px 0 0;font-size:12px;line-height:19px}
.htx-error{color:var(--dsw-alias-state-error-primary);font-size:12.5px;margin:8px 0}
.htx-callout{border:1px solid var(--dsw-alias-border-l3);border-left:3px solid var(--dsw-alias-state-warn-primary);border-radius:10px;padding:10px 14px;font-size:12px;color:var(--dsw-alias-label-secondary)}

/* 卡片与详情 */
.htx-card{border:1px solid var(--dsw-alias-border-l3);border-radius:12px;padding:14px 16px;margin-bottom:12px;background:var(--dsw-alias-bg-base)}
.htx-cardTitle{margin:0 0 10px;font-size:13.5px;font-weight:650}

/* 量能：状态徽标 + 图注 */
.htx-badge{display:inline-flex;align-items:center;height:19px;padding:0 8px;border-radius:999px;font-size:10.5px;line-height:1;font-weight:600;letter-spacing:.02em;border:1px solid transparent;white-space:nowrap}
.htx-badgeUp{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.htx-badgeDown{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent)}
.htx-badgeFlat{color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l3);background:var(--dsw-specific-sidebar-fill)}
.htx-chartNote{margin:6px 0 0;font-size:11px;line-height:1.7;color:var(--dsw-alias-label-tertiary)}
.htx-chartNote b{font-weight:600;color:var(--dsw-alias-label-secondary)}
.htx-intraLegend{display:flex;flex-wrap:wrap;gap:4px 14px;margin:0 0 8px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.htx-intraLegendItem{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;font-variant-numeric:tabular-nums}
.htx-intraLegendItem b{font-weight:600}
.htx-intraSwatch{display:inline-block;width:14px;height:3px;border-radius:2px}
.htx-inlineUp{color:var(--dsw-alias-state-error-primary)}
.htx-inlineDown{color:var(--dsw-alias-state-success-primary)}

/* 股票池方法论说明卡（可折叠） */
.htx-methodCard{border:1px solid var(--dsw-alias-border-l3);border-radius:12px;margin-bottom:12px;background:var(--dsw-specific-sidebar-fill);overflow:hidden}
.htx-methodHead{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:9px 14px;border:none;background:0 0;font:inherit;font-size:12.5px;font-weight:650;color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left}
.htx-methodHead:hover{color:var(--dsw-alias-state-business-primary)}
.htx-methodHead .htx-methodArrow{margin-left:auto;font-size:10px;color:var(--dsw-alias-label-tertiary);transition:transform .2s}
.htx-methodHead[aria-expanded=true] .htx-methodArrow{transform:rotate(90deg)}
.htx-methodBody{padding:2px 16px 12px;font-size:12px;line-height:1.75;color:var(--dsw-alias-label-secondary)}
.htx-methodBody h4{margin:10px 0 4px;font-size:12px;font-weight:650;color:var(--dsw-alias-label-primary)}
.htx-methodBody ol{margin:4px 0;padding-inline-start:1.4em}
.htx-methodBody li{margin-bottom:3px}
.htx-methodBody b{color:var(--dsw-alias-label-primary);font-weight:650}
.htx-methodBody .htx-methodTip{margin-top:8px;padding:7px 10px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);font-size:11.5px}
.htx-tierChain{display:flex;align-items:center;gap:6px;margin:6px 0;flex-wrap:wrap}
.htx-tierChain .htx-tierNode{display:inline-flex;align-items:center;height:22px;padding:0 10px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary)}
.htx-tierChain .htx-tierNode.hot{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.htx-tierChain .htx-tierArrow{color:var(--dsw-alias-label-tertiary);font-size:11px}

/* 强势股：左侧日期导航 + 右侧内容 */
.htx-dateNav{flex:none;width:168px;box-sizing:border-box;display:flex;flex-direction:column;gap:4px;padding:8px;border:1px solid var(--dsw-alias-border-l3);border-radius:12px;background:var(--dsw-specific-sidebar-fill);align-self:flex-start}
.htx-dateNavBtn{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid transparent;border-radius:9px;background:0 0;font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;text-align:left;white-space:nowrap}
.htx-dateNavBtn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.htx-dateNavOn{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);color:var(--dsw-alias-state-business-primary);font-weight:650}
.htx-dateNavDate{font-variant-numeric:tabular-nums}
.htx-dateNavWk{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.htx-dateNavOn .htx-dateNavWk{color:inherit;opacity:.75}
.htx-dateNavCnt{margin-left:auto;font-size:10.5px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}
.htx-dateNavOn .htx-dateNavCnt{color:inherit}
.htx-dateNavHint{padding:6px 4px 2px;font-size:10.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary);border-top:.5px solid var(--dsw-alias-border-l3);margin-top:2px}
.htx-split{display:flex;gap:12px;min-height:0;align-items:flex-start}
.htx-kv{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.htx-kvItem{font-size:12.5px}
.htx-kvItem b{color:var(--dsw-alias-label-secondary);font-weight:500}

/* 列表（资讯） */
/* 资讯页重构：时间轴 / 分类 chips / 龙虎榜图 */
.htx-tl{position:relative;list-style:none;margin:0;padding:0 0 0 74px}
.htx-tl:before{content:"";position:absolute;inset-block:6px;left:62px;width:1px;background:var(--dsw-alias-border-l3)}
.htx-tl>li{position:relative;padding:5px 0 12px}
.htx-tlTime{position:absolute;left:-74px;top:6px;width:52px;text-align:right;font-size:11px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary);line-height:1.5}
.htx-tlDot{position:absolute;left:-15.5px;top:11px;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-border-l3);box-shadow:0 0 0 2px var(--dsw-alias-bg-base)}
.htx-tl>li.reg .htx-tlDot{background:var(--dsw-alias-state-error-primary)}
.htx-tl>li.macro .htx-tlDot{background:var(--dsw-alias-state-business-primary)}
.htx-tl>li.mkt .htx-tlDot{background:var(--dsw-alias-state-warn-primary)}
.htx-tlTitle{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary);line-height:1.55;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.htx-tlSum{font-size:11.5px;color:var(--dsw-alias-label-tertiary);line-height:1.6;margin-top:2px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.htx-tlDate{margin:10px 0 4px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-tertiary);letter-spacing:.04em}
.htx-tl>li:first-child .htx-tlDate{margin-top:0}
.htx-watchToggle{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-base);font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none;white-space:nowrap}
.htx-watchToggle:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-tertiary)}
.htx-watchToggle:has(input:checked){border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);font-weight:600}
.htx-watchToggle input{accent-color:var(--dsw-alias-state-business-primary);margin:0;cursor:pointer}
.htx-catChips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 12px}
.htx-catChip{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-base);font:inherit;font-size:11.5px;color:var(--dsw-alias-label-secondary);cursor:pointer;line-height:1}
.htx-catChip:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-tertiary)}
.htx-catChip[aria-pressed=true]{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);font-weight:600}
.htx-catChip b{font-weight:650;font-variant-numeric:tabular-nums}
.htx-tag{display:inline-flex;align-items:center;height:16px;padding:0 6px;border-radius:5px;font-size:10px;font-weight:600;line-height:1;white-space:nowrap}
.htx-tagReg{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.htx-tagMacro{color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent)}
.htx-tagMkt{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent)}
.htx-tagOther{color:var(--dsw-alias-label-tertiary);background:var(--dsw-specific-sidebar-fill)}
.htx-sumCard{border:1px solid var(--dsw-alias-border-l3);border-inline-start:3px solid var(--dsw-alias-state-business-primary);border-radius:10px;padding:10px 14px;font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary);margin-bottom:12px;background:var(--dsw-alias-bg-base)}
.htx-sumCard b{color:var(--dsw-alias-label-primary);font-weight:650}
.htx-sumCard .htx-up,.htx-sumCard .htx-down{font-weight:650}
.htx-lhbChart{display:flex;flex-direction:column;gap:7px;margin:2px 0 4px}
/* 量能情绪仪表 */
.htx-sentWrap{border:1px solid var(--dsw-alias-border-l3);border-radius:12px;padding:14px 16px;margin-bottom:12px;background:var(--dsw-alias-bg-base)}
.htx-sentHead{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.htx-sentScore{font-size:30px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1}
.htx-sentZone{display:flex;height:10px;border-radius:5px;overflow:hidden;margin:8px 0 4px;position:relative}
.htx-sentZoneSeg{height:100%}
.htx-sentNeedle{position:absolute;top:-3px;width:2px;height:16px;background:var(--dsw-alias-label-primary);border-radius:1px;transition:left .4s}
.htx-sentScale{display:flex;justify-content:space-between;font-size:10px;color:var(--dsw-alias-label-tertiary)}
.htx-sentHints{margin:10px 0 0;font-size:11.5px;line-height:1.8;color:var(--dsw-alias-label-secondary)}
.htx-sentHints b{color:var(--dsw-alias-label-primary)}
.htx-sentHints .htx-warnText{color:var(--dsw-alias-state-warn-primary);font-weight:600}
.htx-rulesList{margin:8px 0 0;padding:0;list-style:none}
.htx-rulesList li{display:flex;gap:8px;align-items:flex-start;padding:5px 10px;border-radius:8px;font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary)}
.htx-rulesList li.hot{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 9%,transparent);color:var(--dsw-alias-label-primary)}
.htx-rulesList li .htx-ruleTag{flex:none;display:inline-flex;align-items:center;height:18px;padding:0 8px;border-radius:5px;font-size:10.5px;font-weight:650;line-height:1;white-space:nowrap;margin-top:1px}
.htx-ruleCaution{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent)}
.htx-ruleNeutral{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent)}
.htx-ruleActive{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent)}
.htx-rulesList li b{color:var(--dsw-alias-label-primary)}
.htx-rulesList li .htx-warnText{color:var(--dsw-alias-state-warn-primary);font-weight:600}
.htx-breadthBar{display:flex;height:16px;border-radius:5px;overflow:hidden;font-size:10px;line-height:16px;color:#fff;text-align:center;font-variant-numeric:tabular-nums}
.htx-breadthUp{background:var(--dsw-alias-state-error-primary)}
.htx-breadthFlat{background:var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary)}
.htx-breadthDown{background:var(--dsw-alias-state-success-primary)}

/* 盘前竞价：状态条 / 指数条 / 分档直方 / 异动卡 */
.htx-aucPhase{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:7px 10px;border:1px solid var(--dsw-alias-border-l3);border-radius:9px;background:var(--dsw-specific-sidebar-fill);margin-bottom:10px;font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.htx-aucPhase.live{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.htx-aucClock{font-variant-numeric:tabular-nums;font-weight:650;color:var(--dsw-alias-label-primary)}
.htx-aucDot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;background:var(--dsw-alias-label-tertiary)}
.htx-aucPhase.live .htx-aucDot{background:var(--dsw-alias-state-error-primary);animation:htx-pulse 1.2s infinite}
@keyframes htx-pulse{0%,100%{opacity:1}50%{opacity:.3}}
.htx-aucNote{color:var(--dsw-alias-label-tertiary);font-size:10.5px;line-height:1.6}
.htx-idxGrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin-bottom:10px}
.htx-idxCard{border:1px solid var(--dsw-alias-border-l3);border-radius:9px;padding:7px 10px;background:var(--dsw-alias-bg-base)}
.htx-idxName{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.htx-idxVal{margin-top:2px;display:flex;align-items:baseline;justify-content:space-between;gap:6px}
.htx-idxOpen{font-size:15px;font-weight:650;font-variant-numeric:tabular-nums}
.htx-idxPct{font-size:12.5px;font-weight:650;font-variant-numeric:tabular-nums}
.htx-distGrid{display:grid;grid-template-columns:repeat(11,1fr);gap:4px;align-items:end;height:78px;padding:6px 4px 0}
.htx-distCol{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;gap:3px;min-width:0}
.htx-distBar{width:100%;max-width:34px;min-height:2px;border-radius:3px 3px 0 0;background:var(--dsw-alias-border-l3);position:relative}
.htx-distCnt{font-size:10px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.htx-distLbl{font-size:9.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;text-align:center}
.htx-cmpChips{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px}
.htx-cmpChip{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.htx-watchHint{display:flex;flex-wrap:wrap;gap:6px}
.htx-watchTag{font-size:11px;padding:3px 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-specific-sidebar-fill);font-variant-numeric:tabular-nums}
.htx-watchTag b{font-weight:650;margin-right:4px}
.htx-aucBandUp{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 72%,var(--dsw-alias-bg-base))}
.htx-aucBandDn{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 72%,var(--dsw-alias-bg-base))}
.htx-aucBandFlat{background:var(--dsw-alias-border-l3)}
.htx-lhbRow{display:grid;grid-template-columns:76px 1fr 76px;gap:10px;align-items:center;cursor:pointer;border-radius:8px;padding:2px 4px}
.htx-lhbRow:hover{background:var(--dsw-alias-interactive-bg-hover)}
.htx-lhbName{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.htx-lhbTrack{position:relative;height:14px;border-radius:4px;background:var(--dsw-specific-sidebar-fill)}
.htx-lhbTrack:before{content:"";position:absolute;left:50%;top:-2px;bottom:-2px;width:1px;background:var(--dsw-alias-border-l3)}
.htx-lhbBar{position:absolute;top:1px;bottom:1px;border-radius:3px;min-width:2px}
.htx-lhbBar.buy{left:50%;background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent),var(--dsw-alias-state-error-primary))}
.htx-lhbBar.sell{right:50%;background:linear-gradient(270deg,color-mix(in srgb,var(--dsw-alias-state-success-primary) 55%,transparent),var(--dsw-alias-state-success-primary))}
.htx-lhbAmt{font-size:11.5px;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.htx-modelSel{width:auto;min-width:150px;font-size:11.5px;padding:4px 6px}
.htx-btnWarn{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 55%,transparent);color:var(--dsw-alias-state-warn-primary)}
.htx-tagExtracted{color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent)}
.htx-reasonChips{display:flex;flex-wrap:wrap;gap:4px;margin-top:2px}
.htx-reasonChip{font-size:10.5px;line-height:1.5;color:var(--dsw-alias-label-tertiary);background:var(--dsw-specific-sidebar-fill);border:1px solid var(--dsw-alias-border-l3);border-radius:5px;padding:1px 6px}
.htx-list{list-style:none;margin:0;padding:0}
.htx-list li{padding:8px 4px;border-bottom:.5px solid var(--dsw-alias-border-l3);font-size:12.5px;line-height:1.7}
.htx-listDate{color:var(--dsw-alias-label-tertiary);margin-right:8px;font-variant-numeric:tabular-nums}

/* 服务状态栏 */
.htx-svc{margin-left:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.htx-dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--dsw-alias-label-caption)}
.htx-dot-up{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary) 22%,transparent)}
.htx-dot-down{background:var(--dsw-alias-state-error-primary)}
.htx-dot-unknown{background:var(--dsw-alias-label-caption)}
.htx-svcLabel{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.htx-ver{font-size:10.5px;line-height:1;padding:3px 6px;border-radius:5px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}
.htx-svcMsg{font-size:11px;color:var(--dsw-alias-state-business-primary);white-space:nowrap}
.htx-svcBtns{display:flex;gap:4px}
.htx-svcBtn{height:24px;padding:0 8px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.htx-svcBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.htx-svcBtn:disabled{opacity:.4;cursor:default}
.htx-tierSel{height:24px;padding:0 4px;font-size:11.5px;min-width:78px;border-radius:7px}

/* API / 文档 */
.htx-api{display:flex;flex-direction:column;gap:18px;max-width:900px}
.htx-apiH2{margin:0;font-size:13px;font-weight:650;border-bottom:.5px solid var(--dsw-alias-border-l3);padding-bottom:6px}
.htx-apiBlock{font-size:12.5px;line-height:1.75;color:var(--dsw-alias-label-secondary)}
.htx-apiBlock p{margin:4px 0}
.htx-code{margin:0;padding:11px 13px;border:1px solid var(--dsw-alias-border-l3);border-radius:10px;background:var(--dsw-specific-sidebar-fill);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.7;overflow:auto;white-space:pre;color:var(--dsw-alias-label-primary)}
.htx-inline{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;background:var(--dsw-alias-interactive-bg-hover);padding:1px 5px;border-radius:4px;color:var(--dsw-alias-state-business-primary)}
.htx-apiTable{width:100%;border-collapse:collapse;font-size:12px}
.htx-apiTable th{text-align:left;font-weight:600;color:var(--dsw-alias-label-tertiary);padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);white-space:nowrap;font-size:11px}
.htx-apiTable td{padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3);vertical-align:top;line-height:1.6}
.htx-apiCard{border:1px solid var(--dsw-alias-border-l3);border-radius:10px;padding:13px 15px;display:flex;flex-direction:column;gap:8px}
.htx-apiOp{margin:0;font-size:12.5px;font-weight:600;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.htx-apiDesc{color:var(--dsw-alias-label-tertiary);font-size:11.5px;font-weight:400}
.htx-apiLabel{margin:4px 0 0;font-size:10.5px;font-weight:600;letter-spacing:.05em;color:var(--dsw-alias-label-tertiary)}
.htx-docHead{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.htx-skillDoc{max-height:440px}

/* Agent 技能 */
.htx-skillIntro{border:1px solid var(--dsw-alias-border-l3);border-left:3px solid var(--dsw-alias-state-business-primary);border-radius:10px;padding:10px 14px;font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:14px;line-height:1.7}
.htx-skillGrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}
.htx-skillCard{border:1px solid var(--dsw-alias-border-l3);border-radius:10px;padding:12px 13px;display:flex;flex-direction:column;gap:7px}
.htx-skillName{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;font-weight:600;color:var(--dsw-alias-state-business-primary)}
.htx-skillDesc{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.htx-prompt{margin:0;padding:6px 9px;border-radius:8px;background:var(--dsw-specific-sidebar-fill);font-size:12px;color:var(--dsw-alias-label-primary);display:flex;gap:8px;align-items:flex-start;justify-content:space-between;line-height:1.6}
.htx-copy{flex:none;border:none;background:0 0;color:var(--dsw-alias-state-business-primary);font:inherit;font-size:11px;cursor:pointer;padding:0;white-space:nowrap}
.htx-copy:hover{text-decoration:underline}

@media (prefers-reduced-motion:reduce){.htx-tab,.htx-btn,.htx-input{transition:none}}
`;

    function Spinner() { return h('div', { className: 'htx-empty' }, '加载中…'); }
    function ErrorBox({ error }) { return error ? h('div', { className: 'htx-error' }, String(error)) : null; }
    function Empty({ text }) { return h('div', { className: 'htx-empty' }, text); }
    /** 股票池方法论说明卡（可折叠，默认收起）。 */
    function MethodCard() {
      const [open, setOpen] = useState(false);
      const li = (children) => h('li', { key: undefined }, children);
      return h('div', { className: 'htx-methodCard' },
        h('button', {
          type: 'button', className: 'htx-methodHead',
          'aria-expanded': open, onClick: () => setOpen(!open),
        },
          '📈 如何构建自己的股票池？',
          h('span', { className: 'htx-methodArrow' }, '▶')),
        open ? h('div', { className: 'htx-methodBody' },
          h('p', { style: { margin: '4px 0 6px' } }, '全面注册制后 A股快速扩容，面对近 6000 家上市公司，投资者无所适从。构建适合自己能力圈的股票池，核心是 ', h('b', null, '做减法'), '。'),
          h('h4', null, '一、行业上必须做减法'),
          h('p', { style: { margin: '2px 0' } }, '只聚焦少数景气度向上的行业——选择比努力更重要，自上而下，选对行业事半功倍：清除长期趋势下行的房地产、基建、建材、装饰装修、家居、钢铁等；必选消费只看创新药，可选消费只看新消费；周期行业只看能源金属与战略金属。'),
          h('h4', null, '二、好行业选好公司'),
          h('p', { style: { margin: '2px 0' } }, '专注取舍，聚焦比发散更重要——减法是做任何事成功的保障，贪多嚼不烂。'),
          h('h4', null, '三、三级股票池，层层选拔'),
          h('div', { className: 'htx-tierChain' },
            h('span', { className: 'htx-tierNode' }, '基础股票池'),
            h('span', { className: 'htx-tierArrow' }, '→'),
            h('span', { className: 'htx-tierNode' }, '精选股票池'),
            h('span', { className: 'htx-tierArrow' }, '→'),
            h('span', { className: 'htx-tierNode hot' }, '交易股票池')),
          h('ol', null,
            h('li', null, h('b', null, '基础股票池'), '：基于券商研报与个股公开信息（公告、投资者互动、官网等）初步筛选，参考来源「专业证券分析」微博。'),
            h('li', null, h('b', null, '精选股票池'), '：在基础池内精选——交易频率高选弹性大的标的，频率低选行业龙头。'),
            h('li', null, h('b', null, '交易股票池'), '：纳入交易范围或本身就是持仓股，结合历史走势与基本面多方研判。')),
          h('h4', null, '四、深度跟踪'),
          h('p', { style: { margin: '2px 0' } }, '层层选拔后要深度了解交易股票，跟踪基本面变化，实时评估驱动力。'),
          h('h4', null, '五、动态更新'),
          h('p', { style: { margin: '2px 0' } }, '剔除基本面瑕疵、业绩下修、股东大幅减持、重组目的不纯、炒作过度等股票。'),
          h('h4', null, '六、日日更新'),
          h('p', { style: { margin: '2px 0' } }, '每天阅读「专业证券分析」「财富密钥」微博内容，随手更新股票池。'),
          h('div', { className: 'htx-methodTip' },
            '💡 小技巧：学会用大模型提问，提升选股和甄别能力。构建股票池是专业和成熟的标志。')) : null);
    }

    /** 手动刷新小按钮：拉取中图标旋转。 */
    function RefreshBtn({ onClick, busy = false, label = '立即刷新' }) {
      return h('button', {
        type: 'button', className: 'htx-refresh' + (busy ? ' htx-refreshOn' : ''),
        title: label, 'aria-label': label,
        onClick,
      }, h('span', { className: 'htx-refreshIcon', 'aria-hidden': 'true' }, '⟳'));
    }
    // ---------- 全局 toast（事件总线，Console 层统一渲染） ----------
    const toastBus = { listeners: [] };
    const notify = (kind, text) => { toastBus.listeners.forEach((f) => f({ kind, text })); };
    const notifyOk = (t) => notify('ok', t);
    const notifyWarn = (t) => notify('warn', t);
    const notifyError = (t) => notify('error', t);

    function ToastHost() {
      const [items, setItems] = useState([]);
      useEffect(() => {
        const on = (m) => {
          const id = Date.now() + Math.random();
          setItems((cur) => [...cur.slice(-4), { ...m, id }]);
          window.setTimeout(() => setItems((cur) => cur.filter((i) => i.id !== id)), 3200);
        };
        toastBus.listeners.push(on);
        return () => { toastBus.listeners = toastBus.listeners.filter((f) => f !== on); };
      }, []);
      if (!items.length) return null;
      return h('div', { className: 'htx-toasts' },
        items.map((i) => h('div', { key: i.id, className: `htx-toast htx-toast-${i.kind}` }, i.text)));
    }

    // ---------- 工具栏原语 ----------
    /** 字段：标签在上、控件在下（专业筛选器布局）。 */
    function Field({ label, children }) {
      return h('div', { className: 'htx-field' }, label ? h('span', { className: 'htx-fieldLabel' }, label) : null, children);
    }
    /** 分段控件。 */
    function Seg({ options, value, onChange, ariaLabel }) {
      return h('div', { className: 'htx-seg', role: 'group', 'aria-label': ariaLabel },
        options.map((o) => h('button', {
          key: o.value, type: 'button', className: 'htx-segBtn', 'aria-pressed': value === o.value,
          onClick: () => onChange(o.value),
        }, o.label)));
    }

    /**
     * 标签编辑器：已选 chips（×移除）+ 已有标签候选（点击添加）+ 输入新标签（回车/逗号确认）。
     * 约束与后端一致：单个≤12字、每只≤10个、自动去重。
     * props: value(数组)、onChange(数组)、allTags(已有标签候选)、onDone/onCancel(可选，浮层模式)。
     */
    function TagEditor({ value, onChange, allTags = [], onDone, onCancel, boxed = false, style = null }) {
      const [draft, setDraft] = useState('');
      const inputRef = useRef(null);
      useEffect(() => { inputRef.current && inputRef.current.focus(); }, []);
      const tags = Array.isArray(value) ? value : [];
      const add = (raw) => {
        const parts = String(raw || '').split(/[,，;；、\s]+/).map((t) => t.trim().slice(0, 12)).filter(Boolean);
        const next = [...tags];
        for (const p of parts) if (!next.includes(p) && next.length < 10) next.push(p);
        onChange(next);
        setDraft('');
      };
      const remove = (t) => onChange(tags.filter((x) => x !== t));
      const candidates = allTags.filter((t) => !tags.includes(t)).slice(0, 8);
      return h('div', { className: 'htx-tagEd' + (boxed ? ' htx-tagEdBox' : ''), style: style || undefined },
        h('div', { className: 'htx-tagEdRow' },
          tags.map((t) => h('span', { key: t, className: 'htx-tagSel' }, t,
            h('button', { type: 'button', className: 'htx-tagSelX', 'aria-label': `移除标签 ${t}`, onClick: () => remove(t) }, '×'))),
          h('input', {
            ref: inputRef, className: 'htx-tagEdInput', value: draft,
            placeholder: tags.length ? '输入新标签' : '输入标签，回车添加',
            onChange: (e) => setDraft(e.target.value),
            onKeyDown: (e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (draft.trim()) add(draft);
                else if (onDone) onDone();   // 空输入回车 = 完成
              }
              if (e.key === 'Escape') { e.preventDefault(); onCancel ? onCancel() : setDraft(''); }
              if (e.key === 'Backspace' && !draft && tags.length) remove(tags[tags.length - 1]);
            },
          })),
        candidates.length ? h('div', { className: 'htx-tagEdCands' },
          h('span', { className: 'htx-tagEdCandsLabel' }, '已有'),
          candidates.map((t) => h('button', {
            key: t, type: 'button', className: 'htx-tagCand',
            title: '添加该标签',
            onMouseDown: (e) => e.preventDefault(),  // 防止 input blur
            onClick: () => add(t),
          }, '＋ ' + t))) : null,
        onDone ? h('div', { className: 'htx-tagEdBtns' },
          onCancel ? h('button', { type: 'button', className: 'htx-btn htx-btnSm', onClick: onCancel }, '取消') : null,
          h('button', { type: 'button', className: 'htx-btn htx-btnSm htx-btnPrimary', onClick: onDone }, '完成')) : null,
      );
    }

    /**
     * 表头列筛选：多选菜单，勾选即时生效，点击外部关闭。
     * selected=null 表示不过滤（全选）；勾满全部自动回到 null。
     * options: [{value, label, count?}]
     */
    function ColFilter({ options, selected, onChange, ariaLabel }) {
      const [open, setOpen] = useState(false);
      const boxRef = useRef(null);
      useEffect(() => {
        if (!open) return undefined;
        const onDoc = (e) => {
          if (boxRef.current && e && e.target && typeof boxRef.current.contains === 'function'
            && !boxRef.current.contains(e.target)) setOpen(false);
        };
        window.addEventListener('mousedown', onDoc);
        return () => window.removeEventListener('mousedown', onDoc);
      }, [open]);
      const allValues = options.map((o) => o.value);
      const active = selected != null;
      const checkedSet = new Set(selected == null ? allValues : selected);
      const toggle = (v) => {
        if (selected == null) onChange(allValues.filter((x) => x !== v));
        else {
          const next = selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v];
          onChange(next.length === allValues.length ? null : next);
        }
      };
      return h('span', { className: 'htx-thFilter', ref: boxRef },
        h('button', {
          type: 'button', className: 'htx-filterBtn' + (active ? ' htx-filterOn' : ''),
          'aria-label': `筛选${ariaLabel || ''}`, 'aria-expanded': open,
          title: active ? `已筛选 ${selected.length}/${allValues.length}（点击修改）` : '筛选（多选）',
          onClick: () => setOpen((o) => !o),
        }, '▾'),
        open ? h('div', { className: 'htx-filterMenu', role: 'menu' },
          h('div', { className: 'htx-filterBar' },
            h('button', { type: 'button', className: 'htx-btn htx-btnSm', onClick: () => onChange(null) }, '全选'),
            h('button', { type: 'button', className: 'htx-btn htx-btnSm', onClick: () => onChange([]) }, '清空'),
            h('span', { className: 'htx-filterCount' }, active ? `${selected.length}/${allValues.length}` : `全部 ${allValues.length}`)),
          options.map((o) => h('label', { key: o.value, className: 'htx-filterItem' },
            h('input', { type: 'checkbox', checked: checkedSet.has(o.value), onChange: () => toggle(o.value) }),
            h('span', { className: 'htx-filterItemLabel' }, o.label),
            o.count != null ? h('span', { className: 'htx-filterCount' }, String(o.count)) : null))) : null);
    }


    function useData(fn, deps, { refreshMs = 0 } = {}) {
      const [state, setState] = useState({ loading: true, refreshing: false, value: null, error: null, updatedAt: null });
      const [tick, setTick] = useState(0);
      const reload = useCallback(() => setTick((t) => t + 1), []);
      const prevDeps = useRef(null);
      // eslint-disable-next-line react-hooks/exhaustive-deps
      useEffect(() => {
        // 查询条件未变（仅定时/手动 reload）且已有数据 ⇒ 静默刷新：
        // 不进 loading、不重挂内容，数据到达后原位替换，UI（滚动/浮层/筛选/输入框）不受打扰。
        const sameQuery = !!(prevDeps.current && prevDeps.current.length === deps.length
          && prevDeps.current.every((d, i) => Object.is(d, deps[i])));
        prevDeps.current = deps;
        let alive = true;
        setState((s) => (sameQuery && s.value
          ? { ...s, refreshing: true, error: null }
          : { ...s, loading: true, refreshing: false, error: null }));
        fn().then((value) => { if (alive) setState({ loading: false, refreshing: false, value, error: null, updatedAt: Date.now() }); })
          .catch((error) => {
            if (!alive) return;
            const msg = error.message || String(error);
            // 刷新失败：旧数据继续展示，仅记录错误供轻提示；首次加载失败才置空
            setState((s) => (s.value
              ? { ...s, loading: false, refreshing: false, error: msg }
              : { loading: false, refreshing: false, value: null, error: msg, updatedAt: null }));
          });
        return () => { alive = false; };
      }, [...deps, tick]);
      useEffect(() => {
        if (!refreshMs) return;
        // 标签页不可见时跳过刷新（后台页面不再占用数据源额度），回到页面时立即补刷一次
        let skipped = false;
        const t = window.setInterval(() => {
          if (document.hidden) { skipped = true; return; }
          reload();
        }, refreshMs);
        const onVisible = () => {
          if (document.hidden || !skipped) return;
          skipped = false;
          reload();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
          window.clearInterval(t);
          document.removeEventListener('visibilitychange', onVisible);
        };
      }, [refreshMs, reload]);
      return { ...state, reload };
    }

    /**
     * 通用数据表：支持列对齐与表头排序。
     * 排序列在列定义上给 sortable:true + sortValue(r)（返回数值或 null，null 沉底）；
     * 组件不持有排序状态，由父组件传入 sort={key,dir} 与 onSortChange(key)（三态：desc → asc → 取消）。
     */
    function DataTable({ columns, rows, getKey, sort, onSortChange }) {
      const th = (c) => {
        const sortable = !!(c.sortable && c.sortValue && onSortChange);
        const isSorted = sortable && sort && sort.key === c.label && sort.dir;
        const ariaSort = sortable ? (isSorted ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none') : undefined;
        const arrow = isSorted ? (sort.dir === 'asc' ? '↑' : '↓') : '⇅';
        const label = sortable
          ? h('button', {
              type: 'button', className: 'htx-thBtn', onClick: () => onSortChange(c.label),
              'aria-label': `按 ${c.label} 排序`,
            },
              c.label,
              h('span', { className: 'htx-thArrow' + (isSorted ? ' htx-thArrowOn' : ''), 'aria-hidden': true }, arrow))
          : c.label;
        return h('th', {
          key: c.label,
          className: c.align === 'right' ? 'htx-num' : (c.headerClass || undefined),
          title: c.headerTitle,
          'aria-sort': ariaSort,
        },
          c.filter ? h('span', { className: 'htx-thCell' }, label, h(ColFilter, { ...c.filter, ariaLabel: c.label })) : label);
      };
      return h('table', { className: 'htx-table' },
        h('thead', null, h('tr', null, columns.map(th))),
        h('tbody', null, rows.map((r, i) =>
          h('tr', { key: getKey ? getKey(r) : i },
            columns.map((c, j) => {
              const cell = c.render ? c.render(r) : fmt(r[c.key]);
              const num = c.align === 'right' ? ' htx-num' : '';
              return h('td', { key: j, className: (c.className ? c.className(r) : '') + num || undefined, title: c.cellTitle ? (c.cellTitle(r) || undefined) : undefined }, cell);
            })))));
    }

    function CandleChart({ bars, height = 220 }) {
      if (!bars || bars.length === 0) return null;
      const W = 720;
      const H = height;
      const pad = 8;
      const lo = Math.min(...bars.map((b) => b.low));
      const hi = Math.max(...bars.map((b) => b.high));
      const range = hi - lo || 1;
      const step = (W - pad * 2) / bars.length;
      const bw = Math.max(1.5, step * 0.6);
      const y = (p) => pad + (hi - p) / range * (H - pad * 2);
      const candles = bars.map((b, i) => {
        const x = pad + i * step + step / 2;
        const up = b.close >= b.open;
        const color = up ? '#e63946' : '#2a9d8f';
        const top = y(Math.max(b.open, b.close));
        const bottom = y(Math.min(b.open, b.close));
        return h('g', { key: i },
          h('line', { x1: x, y1: y(b.high), x2: x, y2: y(b.low), stroke: color, strokeWidth: 1 }),
          h('rect', { x: x - bw / 2, y: top, width: bw, height: Math.max(1, bottom - top), fill: color }));
      });
      return h('svg', { viewBox: `0 0 ${W} ${H}`, style: { width: '100%', height: 'auto', display: 'block' }, 'aria-hidden': true },
        h('g', null, candles));
    }

    function CurveChart({ values, height = 160, color = '#2f6fed', baseline }) {
      if (!values || values.length < 2) return null;
      const W = 720;
      const H = height;
      const pad = 8;
      const lo = baseline != null ? Math.min(baseline, ...values) : Math.min(...values);
      const hi = baseline != null ? Math.max(baseline, ...values) : Math.max(...values);
      const range = hi - lo || 1;
      const step = (W - pad * 2) / (values.length - 1);
      const y = (p) => pad + (hi - p) / range * (H - pad * 2);
      const pts = values.map((p, i) => `${pad + i * step},${y(p)}`).join(' ');
      const elems = [h('polyline', { key: 'line', points: pts, fill: 'none', stroke: color, strokeWidth: 1.6 })];
      if (baseline != null) elems.push(h('line', { key: 'base', x1: 0, y1: y(baseline), x2: W, y2: y(baseline), stroke: 'var(--dsw-alias-border-l3)', strokeWidth: 1 }));
      return h('svg', { viewBox: `0 0 ${W} ${H}`, style: { width: '100%', height: 'auto', display: 'block' }, 'aria-hidden': true }, h('g', null, elems));
    }

    // ---------- 行情/自选 ----------
    const TIER_OPTIONS = [
      { value: 'basic', label: '基础股' },
      { value: 'selected', label: '精选股' },
      { value: 'trading', label: '交易股' },
    ];
    const tierLabel = (v) => (TIER_OPTIONS.find((t) => t.value === v) || TIER_OPTIONS[0]).label;
    /** 领域分类（单选，''=未分类）。 */
    const DOMAIN_OPTIONS = [
      { value: 'finance', label: '大金融' },
      { value: 'consumer', label: '消费' },
      { value: 'cyclical', label: '周期' },
      { value: 'tech', label: '科技' },
    ];
    const domainLabel = (v) => (DOMAIN_OPTIONS.find((d) => d.value === v) || {}).label || '未分类';

    /** 从用户输入提取 6 位代码：支持逗号/空格/换行分隔，批量粘贴。 */
    const parseSymbols = (raw) => {
      const parts = String(raw || '').split(/[\s,，;；、]+/).filter(Boolean);
      const codes = [];
      for (const p of parts) {
        const m = String(p).match(/\d{6}/);
        if (m) codes.push(m[0]);
      }
      return [...new Set(codes)];
    };

    /** 把用户输入切成标签数组（逗号/空格分隔）。 */
    const parseTags = (raw) => String(raw || '').split(/[,，;；、\s]+/).map((t) => t.trim()).filter(Boolean);
    function MarketView() {
      const [symbol, setSymbol] = useState('');
      const [newTier, setNewTier] = useState('basic');
      const [newDomain, setNewDomain] = useState('');   // 添加时的领域分类（''=未分类）
      const [newTagList, setNewTagList] = useState([]);   // 添加时的新标签（数组）
      const [tierSel, setTierSel] = useState(null);   // null=不过滤；数组=命中的 tier（多选）
      const [domainSel, setDomainSel] = useState(null); // null=不过滤；数组=命中的领域（多选）
      const [tagSel, setTagSel] = useState(null);       // null=不过滤；数组=任一命中的标签（多选 OR）
      const [detail, setDetail] = useState(null);
      const [busy, setBusy] = useState(false);
      const [editing, setEditing] = useState(null);
      const [editTags, setEditTags] = useState([]);       // 行内编辑中的标签（数组）
      const [editPos, setEditPos] = useState(null);       // 浮层坐标 {top,left}
      const inputRef = useRef(null);
      const [sug, setSug] = useState([]);
      const [sugIdx, setSugIdx] = useState(0);
      const [sort, setSort] = useState({ key: null, dir: null });
      const sugSeq = useRef(0);
      const sugTimer = useRef(0);
      const list = useData(() => api('watchlist.list'), [], { refreshMs: 15000 });

      useEffect(() => { inputRef.current && inputRef.current.focus(); }, []);

      // 浮层是固定定位：页面滚动/缩放时直接关闭，避免浮层与锚点脱位
      useEffect(() => {
        if (!editing) return undefined;
        const close = () => { setEditing(null); setEditPos(null); };
        window.addEventListener('scroll', close, true);
        window.addEventListener('resize', close);
        return () => {
          window.removeEventListener('scroll', close, true);
          window.removeEventListener('resize', close);
        };
      }, [editing]);

      // 输入变化 → 防抖 250ms 搜索（名称/拼音/代码），过期响应丢弃
      useEffect(() => {
        window.clearTimeout(sugTimer.current);
        const q = symbol.trim();
        if (!q || busy) { setSug([]); setSugIdx(0); return; }
        const seq = ++sugSeq.current;
        sugTimer.current = window.setTimeout(() => {
          api('suggest', { q }).then((v) => {
            if (sugSeq.current !== seq) return;
            setSug(v.items || []);
            setSugIdx(0);
          }).catch(() => { /* 搜索失败不打扰手动输入 */ });
        }, 250);
        return () => window.clearTimeout(sugTimer.current);
      }, [symbol, busy]);

      const closeSug = () => { setSug([]); setSugIdx(0); };
      const pickSug = async (item) => {
        closeSug();
        setSymbol('');
        setBusy(true);
        try {
          const v = await api('watchlist.add', { symbols: [item.code], tier: newTier, domain: newDomain || undefined, tags: newTagList });
          list.reload();
          if (v.added?.length) notifyOk(`已加入 ${item.name}(${item.code})`);
          else if (v.existed?.length) notifyWarn(`${item.code} 已在自选（保留原关注度与标签）`);
        } catch (e) { notifyError(e.message); } finally { setBusy(false); }
      };

      const add = async () => {
        const codes = parseSymbols(symbol);
        if (!codes.length) { notifyError('请输入有效的 6 位 A股代码（如 600519）'); return; }
        setBusy(true);
        try {
          const v = await api('watchlist.add', { symbols: codes, tier: newTier, domain: newDomain || undefined, tags: newTagList });
          setSymbol('');
          setNewDomain('');
          list.reload();
          if (v.added && v.added.length) notifyOk(`已加入 ${v.added.map((x) => `${x.name}(${x.symbol})`).join('、')}`);
          else if (v.existed && v.existed.length) notifyWarn(`已在自选：${v.existed.map((x) => x.symbol).join('、')}（保留原关注度与标签）`);
        } catch (e) {
          notifyError(e.message || String(e));
        } finally { setBusy(false); }
      };
      const remove = async (code) => {
        if (!window.confirm(`确定从自选移除 ${code}？`)) return;
        try { await api('watchlist.remove', { symbols: [code] }); list.reload(); notifyOk(`已移除 ${code}`); } catch (e) { notifyError(e.message); }
      };
      const setTier = async (code, tier) => {
        try { await api('watchlist.setTier', { symbols: [code], tier }); list.reload(); } catch (e) { notifyError(e.message); }
      };
      const setDomain = async (code, domain) => {
        try {
          await api('watchlist.setDomain', { symbols: [code], domain: domain || '' });
          list.reload();
          const label = DOMAIN_OPTIONS.find((d) => d.value === domain)?.label;
          notifyOk(label ? `${code} 领域已设为「${label}」` : `${code} 已清除领域分类`);
        } catch (e) { notifyError(e.message); }
      };
      const removeTag = async (code, tag) => {
        const r = items.find((x) => x.symbol === code);
        const next = (r?.tags || []).filter((t) => t !== tag);
        try {
          await api('watchlist.setTags', { symbols: [code], tags: next });
          list.reload();
          notifyOk(`${code} 已移除标签「${tag}」`);
        } catch (e) { notifyError(e.message); }
      };

      const saveTags = async (code, tags) => {
        setEditing(null);
        setEditPos(null);
        try {
          await api('watchlist.setTags', { symbols: [code], tags: tags || [] });
          list.reload();
          notifyOk((tags || []).length ? `${code} 标签已更新：${(tags || []).join('、')}` : `${code} 标签已清空`);
        } catch (e) { notifyError(e.message); }
      };

      const allTagList = (list.value?.tagCloud || []).map((t) => t.tag);

      /** 打开标签浮层：以点击元素为锚点，放不下时向上翻。 */
      const openTagEditor = (code, tags, ev) => {
        const next = [...(tags || [])];
        setEditTags(next);
        setEditing(code);
        const r = ev && ev.currentTarget ? ev.currentTarget.getBoundingClientRect() : null;
        if (!r) { setEditPos(null); return; }
        const W = 304, H = 188, GAP = 6;
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const left = Math.max(8, Math.min(r.left - 8, vw - W - 8));
        const below = r.bottom + GAP;
        const top = below + H > vh - 8 ? Math.max(8, r.top - H - GAP) : below;
        setEditPos({ top, left });
      };

      const tagsCell = (r) => h('span', { className: 'htx-tags' },
        (r.tags || []).map((t) => h('span', {
          key: t, className: 'htx-tagChip', title: '点击编辑标签',
          onClick: (e) => openTagEditor(r.symbol, r.tags, e),
        },
          t,
          h('button', {
            type: 'button', className: 'htx-tagChipX', 'aria-label': `移除标签 ${t}`,
            title: '移除该标签',
            onClick: (e) => { e.stopPropagation(); removeTag(r.symbol, t); },
          }, '×'))),
        h('button', {
          className: 'htx-tagAdd', title: '编辑标签',
          onClick: (e) => openTagEditor(r.symbol, r.tags, e),
        }, '＋'));

      /** T-n 涨跌幅列：最新价 vs n 个交易日前收盘，右对齐 + 涨跌色。 */
      const tnCol = (n) => ({
        label: `T-${n}`,
        headerTitle: `最新价相对 T-${n + 1} 日收盘的累计涨跌幅（近 ${n + 1} 个交易日；T-1 即近 2 日累计）`,
        render: (r) => {
          const v = r.pctN ? r.pctN[n] : null;
          return v == null ? '-' : `${v >= 0 ? '+' : ''}${v}%`;
        },
        className: (r) => {
          const v = r.pctN ? r.pctN[n] : null;
          return v == null ? '' : v >= 0 ? 'htx-up' : 'htx-down';
        },
        sortable: true,
        sortValue: (r) => (r.pctN ? (r.pctN[n] ?? null) : null),
        align: 'right',
      });
      const TN_LIST = [1, 2, 3, 4, 5, 10, 15, 20, 30];

      const columns = [
        { label: '代码', render: (r) => h('a', { href: '#', style: { color: 'var(--dsw-alias-state-business-primary)', textDecoration: 'none', fontWeight: 600 }, onClick: (e) => { e.preventDefault(); setDetail(r.symbol); } }, r.symbol) },
        { label: '名称', key: 'name' },
        { label: '现价', key: 'price', align: 'right' },
        { label: '最新涨跌幅', headerTitle: '最新价相对上一交易日收盘（当日涨跌）', sortable: true, sortValue: (r) => (r.pctChange ?? null), render: (r) => (r.pctChange != null ? `${r.pctChange >= 0 ? '+' : ''}${r.pctChange}%` : '-'), className: (r) => (r.pctChange >= 0 ? 'htx-up' : 'htx-down'), align: 'right' },
        ...TN_LIST.map(tnCol),
        {
          label: '关注度',
          filter: {
            options: TIER_OPTIONS.map((o) => ({ value: o.value, label: o.label, count: ((list.value?.counts) || {})[o.value] ?? 0 })),
            selected: tierSel,
            onChange: setTierSel,
          },
          render: (r) => h('select', {
            className: 'htx-input htx-tierSel', value: r.tier || 'basic',
            onChange: (e) => setTier(r.symbol, e.target.value),
          }, TIER_OPTIONS.map((o) => h('option', { key: o.value, value: o.value }, o.label))),
        },
        {
          label: '领域',
          headerTitle: '领域分类（单选：大金融/消费/周期/科技，可空）',
          filter: {
            options: [
              { value: '', label: '未分类', count: (list.value?.items || []).filter((i) => !i.domain).length },
              ...DOMAIN_OPTIONS.map((o) => ({ value: o.value, label: o.label, count: (list.value?.items || []).filter((i) => i.domain === o.value).length })),
            ],
            selected: domainSel,
            onChange: setDomainSel,
          },
          render: (r) => h('select', {
            className: 'htx-input htx-tierSel', value: r.domain || '',
            title: '设置领域分类',
            onChange: (e) => setDomain(r.symbol, e.target.value),
          },
            h('option', { key: '', value: '' }, '未分类'),
            DOMAIN_OPTIONS.map((o) => h('option', { key: o.value, value: o.value }, o.label))),
        },
        {
          label: '标签',
          filter: {
            options: (list.value?.tagCloud || []).map((t) => ({ value: t.tag, label: t.tag, count: t.count })),
            selected: tagSel,
            onChange: setTagSel,
          },
          render: tagsCell,
        },
        { label: '', render: (r) => h('button', { className: 'htx-btn htx-btnSm htx-btnDanger', onClick: () => remove(r.symbol) }, '移除') },
      ];

      const items = list.value?.items || [];

      /** 表头排序三态：desc → asc → 取消。 */
      const onSortChange = (key) => setSort((s) => (
        s.key !== key ? { key, dir: 'desc' } : s.dir === 'desc' ? { key, dir: 'asc' } : { key: null, dir: null }
      ));

      // 客户端多选过滤：关注度（命中任一）→ 标签（命中任一，OR）
      const filtered = items
        .filter((i) => (tierSel == null ? true : tierSel.includes(i.tier || 'basic')))
        .filter((i) => (domainSel == null ? true : domainSel.includes(i.domain || '')))
        .filter((i) => (tagSel == null ? true : (i.tags || []).some((t) => tagSel.includes(t))));

      const sortCol = sort.key && sort.dir ? columns.find((c) => c.label === sort.key) : null;
      const displayRows = sortCol && sortCol.sortValue
        ? [...filtered].sort((a, b) => {
            const va = sortCol.sortValue(a), vb = sortCol.sortValue(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;   // 数据不足沉底
            if (vb == null) return -1;
            return sort.dir === 'asc' ? va - vb : vb - va;
          })
        : filtered;

      const counts = list.value?.counts || null;
      const upCount = filtered.filter((i) => (i.pctChange ?? 0) > 0).length;
      const downCount = filtered.filter((i) => (i.pctChange ?? 0) < 0).length;

      return h('div', null,
        // 工具栏：添加组 | 筛选组 | 统计
        h('div', { className: 'htx-toolbar' },
          h(Field, { label: '添加（名称/代码）' },
            h('div', { className: 'htx-sugWrap' },
              h('input', {
                ref: inputRef, className: 'htx-input', style: { width: 185 },
                placeholder: '名称/代码；批量粘贴代码', value: symbol, disabled: busy,
                onChange: (e) => setSymbol(e.target.value),
                onKeyDown: (e) => {
                  if (sug.length) {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setSugIdx((i) => Math.min(i + 1, sug.length - 1)); return; }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setSugIdx((i) => Math.max(i - 1, 0)); return; }
                    if (e.key === 'Escape') { e.preventDefault(); closeSug(); return; }
                    if (e.key === 'Enter' && !busy) { e.preventDefault(); pickSug(sug[sugIdx] || sug[0]); return; }
                  }
                  if (e.key === 'Enter' && !busy) add();
                },
              }),
              sug.length ? h('div', { className: 'htx-sug', role: 'listbox', 'aria-label': '搜索建议' },
                sug.map((s, i) => {
                  const inList = !!items.find((x) => x.symbol === s.code);
                  return h('button', {
                    key: s.code, type: 'button', role: 'option', 'aria-selected': i === sugIdx,
                    className: 'htx-sugItem' + (i === sugIdx ? ' htx-sugOn' : ''),
                    onMouseEnter: () => setSugIdx(i),
                    onClick: () => pickSug(s),
                  },
                    h('span', { className: 'htx-sugCode' }, s.code),
                    h('span', { className: 'htx-sugName' }, s.name),
                    inList ? h('span', { className: 'htx-sugBadge' }, '已在自选') : null,
                    h('span', { className: 'htx-sugMeta' }, s.market.toUpperCase()));
                })) : null)),
          h(Field, { label: '关注度' },
            h('select', { className: 'htx-input', value: newTier, onChange: (e) => setNewTier(e.target.value) },
              TIER_OPTIONS.map((o) => h('option', { key: o.value, value: o.value }, o.label)))),
          h(Field, { label: '领域' },
            h('select', { className: 'htx-input', value: newDomain, onChange: (e) => setNewDomain(e.target.value), title: '领域分类（可选）' },
              h('option', { key: '', value: '' }, '未分类'),
              DOMAIN_OPTIONS.map((o) => h('option', { key: o.value, value: o.value }, o.label)))),
          h(Field, { label: '标签' },
            h(TagEditor, { value: newTagList, onChange: setNewTagList, allTags: allTagList })),
          h('button', { className: 'htx-btn htx-btnPrimary', disabled: busy, onClick: add }, busy ? '加入中…' : '加入自选'),
          h('span', { className: 'htx-meta' },
            `共 ${displayRows.length}/${items.length} 只`,
            list.updatedAt ? ` · ${new Date(list.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
            list.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${list.error}` }, ' · 刷新失败') : null),
          h(RefreshBtn, { busy: list.refreshing, onClick: () => list.reload() }),
        ),
        // 股票池方法论说明卡（可折叠）
        h(MethodCard),
        // 关注度快速筛选：多选切换（与表头 ColFilter 共享 tierSel）
        h('div', { className: 'htx-chipRow' },
          h('span', { className: 'htx-tagCloudLabel' }, '关注度'),
          [{ value: 'basic', label: '基础股' }, { value: 'selected', label: '精选股' }, { value: 'trading', label: '交易股' }].map((o) => {
            const on = tierSel != null && tierSel.includes(o.value);
            const count = items.filter((i) => (i.tier || 'basic') === o.value).length;
            return h('button', {
              key: o.value, type: 'button',
              className: 'htx-tag' + (on ? ' htx-tagOn' : ''),
              title: on ? '点击取消该关注度筛选' : `点击只看${o.label}（${count} 只）`,
              onClick: () => setTierSel(on ? (tierSel.length > 1 ? tierSel.filter((x) => x !== o.value) : null) : [...(tierSel || []), o.value]),
            }, `${o.label} ${count}`);
          }),
          tierSel != null && tierSel.length ? h('button', {
            type: 'button', className: 'htx-tag', style: { borderStyle: 'dashed' },
            onClick: () => setTierSel(null),
          }, '清除') : null),
        // 领域快速筛选：单选切换（与表头 ColFilter 共享 domainSel）
        h('div', { className: 'htx-chipRow' },
          h('span', { className: 'htx-tagCloudLabel' }, '领域'),
          [{ value: '', label: '未分类' }, ...DOMAIN_OPTIONS].map((o) => {
            const on = domainSel != null && domainSel.includes(o.value);
            const count = items.filter((i) => (i.domain || '') === o.value).length;
            return h('button', {
              key: o.value || 'none', type: 'button',
              className: 'htx-tag' + (on ? ' htx-tagOn' : ''),
              title: on ? '点击取消该领域筛选' : `点击只看${o.label}（${count} 只）`,
              onClick: () => setDomainSel(on ? (domainSel.length > 1 ? domainSel.filter((x) => x !== o.value) : null) : [o.value]),
            }, `${o.label} ${count}`);
          }),
          domainSel != null && domainSel.length ? h('button', {
            type: 'button', className: 'htx-tag', style: { borderStyle: 'dashed' },
            onClick: () => setDomainSel(null),
          }, '清除') : null),
        // 标签快速筛选：单选切换（再点取消；与表头多选菜单共享 tagSel）
        allTagList.length ? h('div', { className: 'htx-chipRow' },
          h('span', { className: 'htx-tagCloudLabel' }, '标签'),
          allTagList.map((t) => {
            const on = tagSel != null && tagSel.includes(t);
            return h('button', {
              key: t, type: 'button',
              className: 'htx-tag' + (on ? ' htx-tagOn' : ''),
              title: on ? '点击取消该标签筛选' : '点击只看该标签',
              onClick: () => setTagSel(on ? (tagSel.length > 1 ? tagSel.filter((x) => x !== t) : null) : [...(tagSel || []), t]),
            }, t);
          }),
          tagSel != null && tagSel.length ? h('button', {
            type: 'button', className: 'htx-tag', style: { borderStyle: 'dashed' },
            onClick: () => setTagSel(null),
          }, '清除') : null) : null,
        // 汇总指标条
        items.length ? h('div', { className: 'htx-metrics' },
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '当前显示'), h('p', { className: 'htx-metricValue' }, `${filtered.length}${filtered.length !== items.length ? ` / ${items.length}` : ''}`)),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '今日上涨'), h('p', { className: 'htx-metricValue htx-up' }, String(upCount))),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '今日下跌'), h('p', { className: 'htx-metricValue htx-down' }, String(downCount))),
          (tierSel || domainSel || tagSel) ? h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '筛选'), h('p', { className: 'htx-metricValue' }, [tierSel ? `关注度 ${tierSel.length}` : '', domainSel ? `领域 ${domainSel.length}` : '', tagSel ? `标签 ${tagSel.length}` : ''].filter(Boolean).join(' · '))) : null,
        ) : null,
        // 数据优先：已有数据就一直显示表格（静默刷新只换数据），仅首次加载才转圈/报错
        list.value == null
          ? (list.error ? h(ErrorBox, { error: list.error }) : h(Spinner))
          : !items.length ? h(Empty, {
              text: '自选股为空',
              hint: '在上方输入代码或名称，回车即可加入',
            })
          : !displayRows.length ? h(Empty, {
              text: '当前筛选条件下没有自选股',
              hint: '点击表头的关注度 / 标签筛选图标，勾选更多选项',
            })
          : h(DataTable, { columns, rows: displayRows, getKey: (r) => r.symbol, sort, onSortChange }),
        // 标签编辑浮层：固定定位，浮在表格之上，不参与行高计算
        editing ? h('div', {
          className: 'htx-tagPopMask',
          onMouseDown: () => { setEditing(null); setEditPos(null); },
        },
          h('div', { onMouseDown: (e) => e.stopPropagation() },
            h(TagEditor, {
              key: editing,
              value: editTags,
              onChange: setEditTags,
              allTags: allTagList,
              boxed: true,
              style: editPos ? { top: editPos.top, left: editPos.left } : { top: 120, left: 60 },
              onDone: () => saveTags(editing, editTags),
              onCancel: () => { setEditing(null); setEditPos(null); },
            }))) : null,
        detail ? h(DetailView, { symbol: detail, onClose: () => setDetail(null) }) : null,
      );
    }

    // ---------- 个股详情 ----------
    function DetailView({ symbol, onClose }) {
      const data = useData(() => api('analysis', { symbol }), [symbol]);
      const kline = useData(() => api('kline', { symbol, period: 'day', limit: 60 }), [symbol]);
      if (data.loading) return h(Spinner);
      if (data.error) return h('div', null, h(ErrorBox, { error: data.error }), h('button', { className: 'htx-btn', onClick: onClose }, '返回'));
      const v = data.value;
      const ind = v.indicators || {};
      const q = v.quote || {};
      const items = [
        ['现价', q.price], ['涨跌幅', q.pctChange != null ? `${q.pctChange}%` : '-'], ['市盈率', q.pe],
        ['市净率', q.pb], ['总市值(亿)', q.totalMcap], ['MA5', ind.ma5], ['MA20', ind.ma20],
        ['MACD柱', ind.hist], ['RSI14', ind.rsi14], ['KDJ·K', ind.k],
      ];
      return h('div', { className: 'htx-card' },
        h('div', { className: 'htx-row', style: { justifyContent: 'space-between' } },
          h('h3', { className: 'htx-cardTitle', style: { margin: 0 } }, `${q.name || ''}（${symbol}）`),
          h('button', { className: 'htx-btn', onClick: onClose }, '返回')),
        h('div', { className: 'htx-kv' }, items.map(([k, val]) => h('div', { className: 'htx-kvItem', key: k }, h('b', null, k + ' '), fmt(val)))),
        h('div', { style: { marginTop: 12 } }, kline.loading ? h(Spinner) : kline.value ? h(CandleChart, { bars: kline.value.bars }) : null),
        h('div', { className: 'htx-callout', style: { marginTop: 10 } }, '以上为技术指标数值，仅描述现状，不构成买卖建议。'));
    }

    // ---------- 选股 ----------
    function ScreenView() {
      const [form, setForm] = useState({ sort: 'changepercent', limit: 50, pctMin: '', peMax: '', mcapMinYi: '', turnoverMin: '' });
      const [run, setRun] = useState(null);
      const [picked, setPicked] = useState({});
      const [busy, setBusy] = useState(false);
      const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
      const submit = () => {
        const args = { sort: form.sort, limit: Math.min(100, Number(form.limit) || 50) };
        for (const k of ['pctMin', 'peMax', 'mcapMinYi', 'turnoverMin']) if (form[k] !== '') args[k] = Number(form[k]);
        setPicked({});
        setRun({ ...args });
      };
      const data = useData(() => (run ? api('screen', run) : Promise.resolve(null)), [run]);
      const rows = data.value?.rows || [];
      const pickedCodes = Object.keys(picked).filter((k) => picked[k]);
      const toggle = (code) => setPicked((p) => ({ ...p, [code]: !p[code] }));
      const allOn = rows.length > 0 && pickedCodes.length === rows.length;

      const quickAdd = async (codes) => {
        if (!codes.length) return;
        setBusy(true);
        try {
          const v = await api('watchlist.add', { symbols: codes });
          if (v.added?.length) notifyOk(`已加入自选：${v.added.map((x) => x.symbol).join('、')}`);
          if (v.existed?.length) notifyWarn(`已在自选：${v.existed.map((x) => x.symbol).join('、')}`);
          setPicked({});
        } catch (e) { notifyError(e.message); } finally { setBusy(false); }
      };

      const columns = [
        { label: '', render: (r) => h('input', { type: 'checkbox', checked: !!picked[r.code], onChange: () => toggle(r.code), 'aria-label': `选择 ${r.code}` }) },
        { label: '代码', render: (r) => h('span', { style: { fontWeight: 600 } }, r.code) },
        { label: '名称', key: 'name' },
        { label: '现价', key: 'price', align: 'right' },
        { label: '涨跌幅', render: (r) => (r.pctChange != null ? `${r.pctChange >= 0 ? '+' : ''}${r.pctChange}%` : '-'), className: (r) => (r.pctChange >= 0 ? 'htx-up' : 'htx-down'), align: 'right' },
        { label: '市盈率', key: 'pe', align: 'right' },
        { label: '市值(亿)', key: 'totalMcapYi', align: 'right' },
        { label: '换手率%', key: 'turnover', align: 'right' },
        { label: '', render: (r) => h('button', { className: 'htx-btn htx-btnSm', disabled: busy, onClick: () => quickAdd([r.code]) }, '+ 自选') },
      ];

      return h('div', null,
        h('div', { className: 'htx-toolbar' },
          h(Field, { label: '排序' },
            h('select', { className: 'htx-input', value: form.sort, onChange: set('sort') },
              h('option', { value: 'changepercent' }, '涨跌幅'), h('option', { value: 'amount' }, '成交额'),
              h('option', { value: 'turnoverratio' }, '换手率'), h('option', { value: 'mktcap' }, '总市值'))),
          h(Field, { label: '涨幅下限%' }, h('input', { className: 'htx-input', style: { width: 88 }, placeholder: '不限', value: form.pctMin, onChange: set('pctMin') })),
          h(Field, { label: '市盈率上限' }, h('input', { className: 'htx-input', style: { width: 96 }, placeholder: '不限', value: form.peMax, onChange: set('peMax') })),
          h(Field, { label: '市值下限(亿)' }, h('input', { className: 'htx-input', style: { width: 100 }, placeholder: '不限', value: form.mcapMinYi, onChange: set('mcapMinYi') })),
          h(Field, { label: '换手率下限%' }, h('input', { className: 'htx-input', style: { width: 96 }, placeholder: '不限', value: form.turnoverMin, onChange: set('turnoverMin') })),
          h(Field, { label: '数量' }, h('input', { className: 'htx-input', style: { width: 64 }, value: form.limit, onChange: set('limit') })),
          h('button', { className: 'htx-btn htx-btnPrimary', onClick: submit }, '筛选'),
          run ? h('span', { className: 'htx-meta' }, `命中 ${rows.length} 只`) : null),
        run && rows.length ? h('div', { className: 'htx-chipRow' },
          h('button', { className: 'htx-btn htx-btnSm', onClick: () => setPicked({}) },
            allOn ? '取消全选' : '全选'),
          h('button', { className: 'htx-btn htx-btnSm htx-btnPrimary', disabled: busy || !pickedCodes.length, onClick: () => quickAdd(pickedCodes) },
            busy ? '加入中…' : `加入自选${pickedCodes.length ? ` (${pickedCodes.length})` : ''}`),
          pickedCodes.length ? h('span', { className: 'htx-meta', style: { marginLeft: 0 } }, `已选 ${pickedCodes.length}`) : null) : null,
        data.error ? h(ErrorBox, { error: data.error })
          : !run ? h(Empty, { text: '设置筛选条件', hint: '配置上方条件后点击「筛选」，命中结果可直接加入自选' })
          : data.loading ? h(Spinner)
          : !rows.length ? h(Empty, { text: '没有符合条件的股票', hint: '放宽条件后再试' })
          : h(DataTable, { columns, rows, getKey: (r) => r.code }));
    }

    // ---------- 量能 ----------
    /** 取整刻度的纵轴上限与网格（亿元）。 */
    const niceScale = (hi) => {
      const steps = [500, 1000, 2000, 2500, 5000, 10000, 20000, 50000];
      const s = steps.find((x) => hi / x <= 5) || 50000;
      const max = Math.ceil(hi / s) * s;
      const ticks = [];
      for (let v = 0; v <= max + 1e-9; v += s) ticks.push(v);
      return { max, ticks };
    };

    /** 量能图：柱=日合计成交额（红涨绿跌），折线=MA5。 */
    function EnergyChart({ series, height = 250 }) {
      if (!series || series.length < 2) return null;
      const W = 780, H = height;
      const padL = 54, padR = 12, padT = 12, padB = 26;
      const totals = series.map((r) => r.total ?? 0);
      const maVals = series.map((r) => r.ma5).filter((v) => v != null);
      const { max, ticks } = niceScale(Math.max(...totals, ...(maVals.length ? maVals : [0])));
      const step = (W - padL - padR) / series.length;
      const bw = Math.max(2.5, step * 0.62);
      const y = (v) => padT + (1 - v / max) * (H - padT - padB);
      const xMid = (i) => padL + i * step + step / 2;
      const grid = ticks.map((t) => h('g', { key: `g${t}` },
        h('line', { x1: padL, y1: y(t), x2: W - padR, y2: y(t), stroke: 'var(--dsw-alias-border-l3)', strokeWidth: t === 0 ? 1 : 0.5, strokeDasharray: t === 0 ? '0' : '3 3' }),
        h('text', { x: padL - 8, y: y(t) + 3.5, textAnchor: 'end', fontSize: 9.5, fill: 'var(--dsw-alias-label-tertiary)', style: { fontVariantNumeric: 'tabular-nums' } }, String(t))));
      const bands = series.map((r, i) => {
        const up = (r.pctSh ?? 0) >= 0;
        const color = up ? '#e63946' : '#2a9d8f';
        return h('rect', {
          key: `b${r.date}`, x: xMid(i) - bw / 2, y: y(r.total ?? 0), width: bw,
          height: Math.max(1, y(0) - y(r.total ?? 0)),
          fill: color, rx: 1,
          // 盘中：当日尚未收盘，柱体半透明 + 虚线边框，提示这只是截至当前时刻的累计值
          opacity: r.partial ? 0.45 : 1,
          stroke: r.partial ? color : 'none', strokeWidth: r.partial ? 1 : 0, strokeDasharray: r.partial ? '2 2' : undefined,
        }, h('title', null, `${r.date}${r.partial ? `（盘中，截至 ${r.asOfText || '-'}，全天对比收盘后才有意义）` : ''} 合计 ${r.total} 亿（沪 ${r.sh} / 深 ${r.sz} / 京 ${r.bj}） 上证 ${r.pctSh >= 0 ? '+' : ''}${r.pctSh}%`));
      });
      const maPts = series.map((r, i) => (r.ma5 == null ? null : `${xMid(i)},${y(r.ma5)}`)).filter(Boolean).join(' ');
      const labels = [];
      let lastMonth = '';
      series.forEach((r, i) => {
        const month = r.date.slice(5, 7);
        const isLast = i === series.length - 1;
        if (i === 0 || month !== lastMonth) labels.push(h('text', { key: `x${i}`, x: xMid(i), y: H - 8, textAnchor: 'middle', fontSize: 9.5, fill: 'var(--dsw-alias-label-tertiary)' }, `${month}月`));
        if (isLast) labels.push(h('text', { key: 'xlast', x: xMid(i), y: H - 8, textAnchor: 'middle', fontSize: 9.5, fill: 'var(--dsw-alias-label-secondary)' }, r.date.slice(5)));
        lastMonth = month;
      });
      return h('svg', { viewBox: `0 0 ${W} ${H}`, style: { width: '100%', height: 'auto', display: 'block' }, role: 'img', 'aria-label': '成交额趋势图' },
        h('g', null, grid),
        h('g', null, bands),
        maPts ? h('polyline', { points: maPts, fill: 'none', stroke: '#2f6fed', strokeWidth: 1.6, strokeLinejoin: 'round' }) : null,
        h('g', null, labels));
    }

    const yi = (v, d = 1) => (v == null ? '-' : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
    const signed = (v, d = 1) => (v == null ? '-' : `${v > 0 ? '+' : ''}${yi(v, d)}`);
    /** 指标卡（量能页日级指标与分钟量能卡片共用）。 */
    const Metric = (label, value, cls) => h('div', { className: 'htx-metric' },
      h('p', { className: 'htx-metricLabel' }, label),
      h('p', { className: 'htx-metricValue' + (cls ? ' ' + cls : '') }, value));

    /**
     * 模拟仓当日盘中盈亏趋势图（分时折线）。
     * points: [{t:'hh:mm', minutes, totalDayPnl}]（按 minutes 升序）；
     * max/min: 调用方从采样点里选出的当日最高/最低点（在图上标注数值与时间）；
     * close: 收盘记录（若已生成，作为虚线终点参考值）。
     */
    // 指数水位曲线顺序与配色（与图例一致）：账户水位用主蓝，三条指数用区分度较高的暖/冷色（避开均值线 #b8860b）
    const INDEX_WATER_ORDER = ['hs300', 'kcb50', 'cybz'];
    const INDEX_WATER_COLORS = { hs300: '#e76f51', kcb50: '#8e44ad', cybz: '#0891b2' };
    // 个股当日盈亏曲线配色（按首次出现顺序分配，避开账户主蓝/均值金与指数水位色）
    const STOCK_LINE_COLORS = ['#10b981', '#d946ef', '#f59e0b', '#6366f1', '#ec4899', '#65a30d', '#0ea5e9', '#f97316', '#a855f7', '#14b8a6', '#e11d48', '#64748b'];
    function PnlChart({ points, max, min, indexWaters, height = 200 }) {
      const [hov, setHov] = useState(null); // 悬停命中的采样点（最近邻）
      const [hiddenStocks, setHiddenStocks] = useState(() => new Set()); // 图例点击隐藏的个股 symbol
      if (!points || points.length < 2) return null;
      // 持仓个股当日盈亏序列：采样点 stocks[{symbol,name,dayPnl,closed?}] 按 symbol 串成时间序列。
      // 旧采样点没有个股明细，曲线从首次带明细的采样点开始；配色按首次出现顺序固定。
      const stockSeries = [];
      {
        const bySym = new Map();
        for (const p of points) {
          for (const s of (Array.isArray(p.stocks) ? p.stocks : [])) {
            if (!s || s.symbol == null || s.dayPnl == null) continue;
            let st = bySym.get(s.symbol);
            if (!st) {
              st = { symbol: s.symbol, name: s.name || s.symbol, color: STOCK_LINE_COLORS[stockSeries.length % STOCK_LINE_COLORS.length], values: [], closed: false };
              bySym.set(s.symbol, st);
              stockSeries.push(st);
            }
            if (s.name) st.name = s.name;
            st.values.push([p.minutes, s.dayPnl]);
            st.closed = !!s.closed;
          }
        }
      }
      const visibleStocks = stockSeries.filter((s) => !hiddenStocks.has(s.symbol));
      const toggleStock = (symbol) => setHiddenStocks((prev) => {
        const next = new Set(prev);
        if (next.has(symbol)) next.delete(symbol); else next.add(symbol);
        return next;
      });
      const W = 780;
      // 有持仓个股曲线时适当加高图表，确保悬停气泡能容纳「账户 + 全部个股 + 指数」所有行
      const H = Math.max(height, stockSeries.length ? Math.min(420, 164 + stockSeries.length * 13) : height);
      const padL = 60, padR = 14, padT = 16, padB = 24;
      // 按固定顺序筛出含有效分时序列的指数；右侧为指数水位预留 34px 的 0~100% 刻度轴，无指数数据时不留白
      const idxEntries = indexWaters
        ? [
            ...INDEX_WATER_ORDER.filter((k) => Array.isArray(indexWaters[k]?.series) && indexWaters[k].series.length >= 2).map((k) => [k, indexWaters[k]]),
            ...Object.entries(indexWaters).filter(([k, r]) => !INDEX_WATER_ORDER.includes(k) && Array.isArray(r?.series) && r.series.length >= 2),
          ]
        : [];
      const hasIdx = idxEntries.length > 0;
      const plotR = hasIdx ? W - padR - 34 : W - padR;
      // 交易时段轴范围：9:25(565) — 15:00(压缩后 810)。横轴把午休压缩掉：
      // 压缩映射 cm(m)：上午原样；午后(≥780)整体左移 90 分钟（11:30 与 13:00 在同一格），折线连续无空白。
      const T0 = 565, T1 = 810;
      const cm = (m) => (m <= 690 ? m : m < 780 ? 690 : m - 90);
      const vals = points.map((p) => p.totalDayPnl).filter((v) => v != null);
      if (!vals.length) return null;
      // 账户当日盈亏原始范围（也用于指数水位 0~100% 的纵向映射，不随个股曲线扩轴改变）
      let acctLo = Math.min(...vals), acctHi = Math.max(...vals);
      if (max?.totalDayPnl != null) acctHi = Math.max(acctHi, max.totalDayPnl);
      if (min?.totalDayPnl != null) acctLo = Math.min(acctLo, min.totalDayPnl);
      if (acctLo === acctHi) { acctLo -= 1; acctHi += 1; }
      // 左轴范围纳入当前可见的个股当日盈亏曲线，避免个别股票波动大于账户合计时被裁掉
      let lo = acctLo, hi = acctHi;
      for (const s of visibleStocks) {
        for (const [, v] of s.values) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (lo === hi) { lo -= 1; hi += 1; }
      const span = hi - lo;
      lo -= span * 0.12; hi += span * 0.12;
      const x = (m) => padL + ((cm(m) - T0) / (T1 - T0)) * (plotR - padL);
      const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
      // 指数水位 0~100% 映射到账户日内最低~最高，避开上下 12% 留白造成的视觉偏移
      //（命名 yWater：避免遮蔽外层「亿」格式化函数 yi）
      const yLo = y(acctLo), yHi = y(acctHi);
      const yWater = (w) => yLo - (w / 100) * (yLo - yHi);
      const zero = Math.min(Math.max(y(0), padT), H - padB);
      // 纵轴 4 条网格：lo..hi 等分
      const ticks = [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3);
      const grid = ticks.map((t, i) => h('g', { key: `g${i}` },
        h('line', { x1: padL, y1: y(t), x2: plotR, y2: y(t), stroke: 'var(--dsw-alias-border-l3)', strokeWidth: Math.abs(t) < 1e-9 ? 1 : 0.5, strokeDasharray: Math.abs(t) < 1e-9 ? '0' : '3 3' }),
        h('text', { x: padL - 8, y: y(t) + 3.5, textAnchor: 'end', fontSize: 9.5, fill: 'var(--dsw-alias-label-tertiary)', style: { fontVariantNumeric: 'tabular-nums' } }, `${t >= 0 ? '+' : ''}${yi(t, 0)}`)));
      // 右轴：指数水位 0%/50%/100% 刻度（仅在有指数序列时绘制）
      const idxAxis = !hasIdx ? null : [0, 50, 100].map((w) => h('text', { key: `iw${w}`, x: plotR + 4, y: yWater(w) + 3.5, fontSize: 9, fill: 'var(--dsw-alias-label-tertiary)', style: { fontVariantNumeric: 'tabular-nums' } }, `${w}%`));
      // 指数水位曲线：直接使用后端按「截至最后采样时刻」截断并计算的 series[{m, w}]，以压缩横轴与 yWater 对齐绘制
      const idxPaths = !hasIdx ? [] : idxEntries.map(([key, r]) => {
        const d = r.series.map((pt, i) => `${i ? 'L' : 'M'}${x(pt.m).toFixed(1)},${yWater(pt.w).toFixed(1)}`).join(' ');
        return { key, color: INDEX_WATER_COLORS[key] || '#888', d };
      });
      // 个股当日盈亏曲线（左轴金额，与账户线同单位）
      const stockPaths = visibleStocks.filter((s) => s.values.length).map((s) => ({
        key: s.symbol,
        color: s.color,
        last: s.values[s.values.length - 1],
        d: s.values.map(([m, v], i) => `${i ? 'L' : 'M'}${x(m).toFixed(1)},${y(v).toFixed(1)}`).join(' '),
      }));
      // 右轴标题：水位
      const idxAxisTitle = !hasIdx ? null : h('text', { x: plotR + 4, y: padT - 4, fontSize: 9, fill: 'var(--dsw-alias-label-tertiary)' }, '水位');
      // 午休已压缩，折线/面积全程连续
      const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.minutes).toFixed(1)},${y(p.totalDayPnl).toFixed(1)}`).join(' ');
      const area = `${path} L${x(points[points.length - 1].minutes).toFixed(1)},${zero} L${x(points[0].minutes).toFixed(1)},${zero} Z`;
      // 均值线：开仓以来逐点累计平均（截至今日采样点的算术平均），展示当日盈亏的整体中枢
      const avgPts = [];
      {
        let sum = 0;
        for (let i = 0; i < points.length; i++) {
          const v = points[i].totalDayPnl;
          if (v == null) continue;
          sum += v;
          avgPts.push([x(points[i].minutes), y(sum / (i + 1))]);
        }
      }
      const avgPath = avgPts.length > 1 ? avgPts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ') : null;
      const avgNow = avgPts.length ? (() => { let s = 0, n = 0; for (const p of points) { if (p.totalDayPnl == null) continue; s += p.totalDayPnl; n++; } return s / n; })() : null;
      // 时刻轴刻度（压缩轴，分钟为真实交易分钟，x() 内部做 cm 压缩）：9:30 / 10:30 / 11:30|13:00（同一格）/ 14:00 / 15:00
      const xt = [[570, '9:30'], [630, '10:30'], [690, '11:30/13:00'], [840, '14:00'], [900, '15:00']];
      const marker = (p, cls, color, label) => {
        if (!p || p.totalDayPnl == null) return null;
        const txt = `${label === '最高' ? '↑' : '↓'}${p.t} ${p.totalDayPnl >= 0 ? '+' : ''}${fmt(p.totalDayPnl)}`;
        return h('g', { key: label },
          h('circle', { cx: x(p.minutes), cy: y(p.totalDayPnl), r: 3.5, fill: color, stroke: 'var(--dsw-alias-bg-card, #fff)', strokeWidth: 1 },
            h('title', null, `${label} ${p.t}：${p.totalDayPnl >= 0 ? '+' : ''}${fmt(p.totalDayPnl)}`)),
          h('text', { x: Math.min(Math.max(x(p.minutes), padL + 24), plotR - 24), y: y(p.totalDayPnl) + (cls === 'max' ? -7 : 13), textAnchor: 'middle', fontSize: 9.5, fontWeight: 600, fill: color, style: { fontVariantNumeric: 'tabular-nums' } }, txt));
      };
      // 悬停：把鼠标横坐标换算成分钟，命中最近采样点（限当日有数据的分钟范围）
      const onMove = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (!r.width) return;
        // 鼠标横坐标 → SVG 坐标：hover 矩形覆盖 [padL, plotR]，屏幕像素宽 r.width 对应 SVG 宽 plotR-padL
        const vx = padL + ((e.clientX - r.left) / r.width) * (plotR - padL);
        let best = null, bd = Infinity;
        for (const p of points) {
          if (p.totalDayPnl == null) continue;
          const d = Math.abs(x(p.minutes) - vx);
          if (d < bd) { bd = d; best = p; }
        }
        setHov(best); // 落在绘图区内即吸附最近采样点（采样密集时即悬停分钟，稀疏时取最近点）
      };
      // crosshair + 数值气泡（跟随命中的采样点，靠边自动左翻）
      // 水位色阶：≥60 红（日内高位）· ≤30 绿（日内低位）· 其余蓝（中性）
      const waterCls = (w) => (w >= 60 ? '#e63946' : w <= 30 ? '#2a9d8f' : '#2f6fed');
      const rawLo = Math.min(...vals), rawHi = Math.max(...vals), rawRg = rawHi - rawLo;
      const waterAt = (v) => (rawRg > 1e-6 ? Math.round(((v - rawLo) / rawRg) * 100) : 50);
      const tip = (() => {
        if (!hov) return null;
        const hx = x(hov.minutes), hy = y(hov.totalDayPnl);
        const pnl = `${hov.totalDayPnl >= 0 ? '+' : ''}${fmt(hov.totalDayPnl)}`;
        const color = hov.totalDayPnl >= 0 ? '#e63946' : '#2a9d8f';
        const wl = waterAt(hov.totalDayPnl);
        const lines = [{ tx: hov.t }, { tx: `当日盈亏 ${pnl}`, color, bold: true }];
        if (hov.totalOpDayPnl != null) {
          const opS = `${hov.totalOpDayPnl > 0 ? '+' : ''}${fmt(hov.totalOpDayPnl)}`;
          const opC = hov.totalOpDayPnl > 0 ? '#e63946' : hov.totalOpDayPnl < 0 ? '#2a9d8f' : undefined;
          lines.push({ tx: `操作增量 ${opS}`, color: opC });
        }
        if (hov.totalAssets != null) lines.push({ tx: `总资产 ${fmt(hov.totalAssets)}` });
        lines.push({ tx: `账户水位 ${wl}%`, color: waterCls(wl) });
        // 持仓个股当日盈亏（与持仓表同口径；仅显示当前图例可见的个股）
        const hovStocks = new Map();
        for (const s of (Array.isArray(hov.stocks) ? hov.stocks : [])) {
          if (s && s.symbol != null && s.dayPnl != null) hovStocks.set(s.symbol, s);
        }
        const stockRows = visibleStocks.filter((s) => hovStocks.has(s.symbol)).map((s) => [s, hovStocks.get(s.symbol)]);
        const shownStockRows = stockRows.slice(0, 20);
        for (const [s, r] of shownStockRows) {
          const v = r.dayPnl;
          lines.push({ tx: `${s.name} ${v >= 0 ? '+' : ''}${fmt(v)}${r.closed ? '（已清仓）' : ''}`, color: s.color });
        }
        if (stockRows.length > shownStockRows.length) lines.push({ tx: `…另有 ${stockRows.length - shownStockRows.length} 只（见图例）` });
        // 指数水位对照：从各指数同口径 series 中取截至 hov.minutes 的最后一点及相对账户水位差值
        if (hasIdx) {
          for (const [key, r] of idxEntries) {
            let picked = null;
            for (const pt of r.series) {
              if (pt.m <= hov.minutes) picked = pt;
            }
            if (!picked) continue;
            const diff = wl - picked.w;
            const diffTxt = diff > 0 ? `+${diff}` : String(diff);
            lines.push({ tx: `${r.name} ${picked.w}% (${diffTxt})`, color: INDEX_WATER_COLORS[key] || '#888' });
          }
        }
        // 气泡宽度按最长一行文本估算（中文字符约 10.5px、西文数字约 6.2px），上限 260px
        const textW = (s) => [...String(s)].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 10.5 : 6.2), 0);
        const bw = Math.max(hasIdx ? 136 : 114, Math.min(260, Math.max(...lines.map((ln) => textW(ln.tx) + 20))));
        const bh = 14 + lines.length * 13;
        const bx = hx + 12 + bw > plotR ? hx - 12 - bw : hx + 12;
        const by = Math.min(Math.max(hy - bh / 2, 2), Math.max(2, H - padB - bh));
        return h('g', { className: 'htx-pnlTip' },
          h('line', { x1: hx, y1: padT, x2: hx, y2: H - padB, stroke: 'var(--dsw-alias-border-l2, #bbb)', strokeWidth: 1, strokeDasharray: '3 3' }),
          h('circle', { cx: hx, cy: hy, r: 4.5, fill: '#2f6fed', stroke: 'var(--dsw-alias-bg-card, #fff)', strokeWidth: 1.5 }),
          h('g', null, shownStockRows.map(([s, r]) => h('circle', { key: s.symbol, cx: hx, cy: y(r.dayPnl), r: 2.5, fill: s.color, stroke: 'var(--dsw-alias-bg-card, #fff)', strokeWidth: 0.8 }))),
          h('rect', { x: bx, y: by, width: bw, height: bh, rx: 4, fill: 'var(--dsw-alias-bg-card, #fff)', stroke: 'var(--dsw-alias-border-l2, #ddd)', strokeWidth: 1, opacity: 0.96 }),
          lines.map((ln, i) => h('text', { key: i, x: bx + 9, y: by + 16 + i * 13, fontSize: 10.5, fill: ln.color || 'var(--dsw-alias-label-secondary, #555)', fontWeight: ln.bold ? 600 : 400, style: { fontVariantNumeric: 'tabular-nums' } }, ln.tx)));
      })();
      // 个股图例：色点 + 名称 + 最新当日盈亏（已清仓标注），点击切换曲线显隐
      const stockLegend = !stockSeries.length ? null : h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px', margin: '2px 0 6px', fontSize: 11 } },
        stockSeries.map((s) => {
          const hidden = hiddenStocks.has(s.symbol);
          const latest = s.values.length ? s.values[s.values.length - 1][1] : null;
          const tone = latest == null ? undefined : latest >= 0 ? '#e63946' : '#2a9d8f';
          return h('button', { key: s.symbol, type: 'button', 'aria-pressed': !hidden, title: `点击${hidden ? '显示' : '隐藏'} ${s.name}（${s.symbol}）当日盈亏曲线`, onClick: () => toggleStock(s.symbol), style: { display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 10, padding: '2px 8px', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', font: 'inherit', fontSize: 11, lineHeight: '16px', cursor: 'pointer', opacity: hidden ? 0.45 : 1 } },
            h('span', { style: { width: 8, height: 8, borderRadius: 4, background: s.color, display: 'inline-block' } }),
            `${s.name} `,
            h('span', { style: { fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: hidden ? undefined : tone } }, latest == null ? '-' : `${latest >= 0 ? '+' : ''}${fmt(latest)}`),
            s.closed && h('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, '已清仓'));
        }),
        h('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, '点击图例显示/隐藏 · 个股与账户共用左轴（元）'),
        points.some((p) => !Array.isArray(p.stocks)) && h('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, '旧采样无个股明细，个股曲线从新采样开始'));
      return h('div', null,
        stockLegend,
        h('svg', { viewBox: `0 0 ${W} ${H}`, style: { width: '100%', height: 'auto', display: 'block' }, role: 'img', 'aria-label': '当日盈亏分时趋势图' },
        h('g', null, grid),
        // 0 轴加粗已在 grid 内（t≈0 时 strokeDasharray 0）；压缩轴下 11:30 与 13:00 重合于同一格，无空白区，无需分隔线
        h('path', { d: area, fill: 'var(--dsw-alias-state-success-primary, #2a9d8f)', opacity: 0.08 }),
        h('path', { d: path, fill: 'none', stroke: '#2f6fed', strokeWidth: 1.8, strokeLinejoin: 'round' }),
        avgPath && h('path', { d: avgPath, fill: 'none', stroke: '#b8860b', strokeWidth: 1.2, strokeDasharray: '5 4', strokeLinejoin: 'round' }),
        idxAxis,
        idxAxisTitle,
        idxPaths.map((p) => h('path', { key: p.key, d: p.d, fill: 'none', stroke: p.color, strokeWidth: 1, strokeDasharray: '2 2', strokeLinejoin: 'round', opacity: 0.65 })),
        stockPaths.map((p) => h('path', { key: `s-${p.key}`, d: p.d, fill: 'none', stroke: p.color, strokeWidth: 1.3, strokeLinejoin: 'round', opacity: 0.9 })),
        stockPaths.map((p) => h('circle', { key: `sl-${p.key}`, cx: x(p.last[0]), cy: y(p.last[1]), r: 2.5, fill: p.color })),
        // 最新点空心圆
        (() => { const p = points[points.length - 1]; return h('circle', { cx: x(p.minutes), cy: y(p.totalDayPnl), r: 3, fill: '#2f6fed' }, h('title', null, `${p.t}：${p.totalDayPnl >= 0 ? '+' : ''}${fmt(p.totalDayPnl)}`)); })(),
        h('g', null, marker(max, 'max', '#e63946', '最高'), marker(min, 'min', '#2a9d8f', '最低')),
        avgNow != null && h('text', { x: plotR - 4, y: y(avgNow) - 4, textAnchor: 'end', fontSize: 9.5, fontWeight: 600, fill: '#b8860b', style: { fontVariantNumeric: 'tabular-nums' } }, `均值 ${avgNow >= 0 ? '+' : ''}${yi(avgNow, 0)}`),
        h('g', null, xt.map(([m, lb]) => h('text', { key: lb, x: Math.min(x(m), plotR - 12), y: H - 7, textAnchor: 'middle', fontSize: 9.5, fill: 'var(--dsw-alias-label-tertiary)' }, lb))),
        tip,
        h('rect', { x: padL, y: padT, width: plotR - padL, height: H - padT - padB, fill: 'transparent', style: { cursor: 'crosshair' }, onMouseMove: onMove, onMouseLeave: () => setHov(null) })));
    }
    const pctStr = (v) => (v == null ? '-' : `${v > 0 ? '+' : ''}${v}%`);

    // ---------- 分钟量能：近 5 个交易日累计成交额对比 ----------
    // 历史交易日配色（由近及远），避开本页表示涨跌的红/绿；最新交易日固定用主蓝加粗
    const INTRADAY_PRIOR_COLORS = ['#e76f51', '#0891b2', '#8e44ad', '#8a94a6'];
    const INTRADAY_LATEST_COLOR = '#2f6fed';
    const minuteText = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    /** 各交易日曲线颜色：最新交易日主蓝，其余按距最新交易日由近及远取色。 */
    const intradayColor = (series, s) => {
      const latest = series.find((p) => p.isLatest) || series[series.length - 1];
      if (s === latest) return INTRADAY_LATEST_COLOR;
      const prior = series.filter((p) => p !== latest);
      return INTRADAY_PRIOR_COLORS[(prior.length - 1 - prior.indexOf(s)) % INTRADAY_PRIOR_COLORS.length];
    };

    /**
     * 近 5 个交易日累计成交额对比图：每个交易日一条「开盘起截至该分钟的累计成交额」曲线（沪深两市合计、不含京市，亿）。
     * minutes：交易分钟轴（09:30=570 起，跳过午休接 13:01=781 至 15:00=900）；
     * series：[{date,isLatest,cum[],total,coveredTo}]，cum 与 minutes 等长，coveredTo 为最后一个有数据分钟的下标；
     * step：采样粒度（相邻两个点间隔的分钟数）。
     */
    function EnergyIntradayChart({ minutes, series, step, height = 250, baseLabel = '昨日' }) {
      const [hov, setHov] = useState(null); // 悬停命中的采样点下标（minutes 中）
      if (!minutes?.length || !series?.length) return null;
      const W = 780, H = height;
      const padL = 60, padR = 14, padT = 14, padB = 24;
      const plotR = W - padR;
      // 横轴沿用 PnlChart 的午休压缩：上午原样，午后整体左移 90 分钟（11:30 与 13:00 同一格）
      const T0 = 570, T1 = 810;
      const cm = (m) => (m <= 690 ? m : m < 780 ? 690 : m - 90);
      const x = (m) => padL + ((cm(m) - T0) / (T1 - T0)) * (plotR - padL);
      const { max, ticks } = niceScale(Math.max(1, ...series.map((s) => s.total ?? 0)));
      const y = (v) => padT + (1 - v / max) * (H - padT - padB);
      const latest = series.find((s) => s.isLatest) || series[series.length - 1];
      // 采样网格：每 step 分钟一个点，并始终包含最后一个分钟
      const last = minutes.length - 1;
      const grid = [];
      for (let i = 0; i <= last; i += step) grid.push(i);
      if (grid[grid.length - 1] !== last) grid.push(last);
      const paths = series.map((s) => {
        // 只画到已有数据的分钟；末端点不在网格上时（盘中）单独补上
        const idxs = grid.filter((i) => i <= s.coveredTo);
        if (s.coveredTo >= 0 && idxs[idxs.length - 1] !== s.coveredTo) idxs.push(s.coveredTo);
        return { s, color: intradayColor(series, s), idxs };
      });
      const gridEls = ticks.map((t) => h('g', { key: `g${t}` },
        h('line', { x1: padL, y1: y(t), x2: plotR, y2: y(t), stroke: 'var(--dsw-alias-border-l3)', strokeWidth: t === 0 ? 1 : 0.5, strokeDasharray: t === 0 ? '0' : '3 3' }),
        h('text', { x: padL - 8, y: y(t) + 3.5, textAnchor: 'end', fontSize: 9.5, fill: 'var(--dsw-alias-label-tertiary)', style: { fontVariantNumeric: 'tabular-nums' } }, yi(t, 0))));
      // 历史交易日先画，最新交易日最后画（压在最上层）；前一交易日是对比基准，画成较粗的虚线，更早的交易日淡化
      const prev = series.indexOf(latest) > 0 ? series[series.indexOf(latest) - 1] : null;
      const lineEls = [...paths].sort((a, b) => (a.s === latest ? 1 : 0) - (b.s === latest ? 1 : 0)).map(({ s, color, idxs }) => (idxs.length
        ? h('path', {
            key: s.date, fill: 'none', stroke: color,
            strokeWidth: s === latest ? 2.2 : s === prev ? 1.8 : 1,
            opacity: s === latest ? 1 : s === prev ? 0.95 : 0.4,
            strokeDasharray: s === prev ? '6 4' : undefined,
            strokeLinejoin: 'round', strokeLinecap: 'round',
            d: idxs.map((i, k) => `${k ? 'L' : 'M'}${x(minutes[i]).toFixed(1)},${y(s.cum[i]).toFixed(1)}`).join(' '),
          })
        : null));
      const endPt = latest.coveredTo >= 0 ? { m: minutes[latest.coveredTo], v: latest.cum[latest.coveredTo] } : null;
      const xt = [[570, '09:30'], [630, '10:30'], [690, '11:30/13:00'], [840, '14:00'], [900, '15:00']];
      // 悬停：鼠标横坐标换算成 SVG 坐标后，吸附到最近的采样点
      const onMove = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (!r.width) return;
        const vx = padL + ((e.clientX - r.left) / r.width) * (plotR - padL);
        let best = null, bd = Infinity;
        for (const i of grid) {
          const d = Math.abs(x(minutes[i]) - vx);
          if (d < bd) { bd = d; best = i; }
        }
        setHov(best);
      };
      // 竖向参考线 + 数值气泡：该时刻各交易日的累计成交额，以及最新交易日较前一交易日（对比基准）同期的偏离
      const tip = (() => {
        if (hov == null) return null;
        const hx = x(minutes[hov]);
        const rows = paths
          .map(({ s, color }) => ({ s, color, v: hov <= s.coveredTo ? s.cum[hov] : null }))
          .sort((a, b) => (b.s === latest ? 1 : 0) - (a.s === latest ? 1 : 0));
        const lv = rows.find((r) => r.s === latest)?.v;
        const pv = prev && hov <= prev.coveredTo ? prev.cum[hov] : null;   // 对比基准：前一交易日同一时刻的累计值
        const lines = [{ tx: minuteText(minutes[hov]), bold: true }];
        for (const r of rows) lines.push({ tx: `${r.s.date.slice(5)}${r.s === prev ? `（${baseLabel}）` : ''}  ${yi(r.v, 1)}`, color: r.color, bold: r.s === latest });
        if (lv != null && pv != null) {
          const d = lv - pv;
          const dp = pv > 0 ? (d / pv) * 100 : null;
          lines.push({ tx: `较${baseLabel}同期 ${signed(d)}（${pctStr(dp)}）`, color: d > 0 ? '#e63946' : d < 0 ? '#2a9d8f' : undefined });
        }
        const bw = 186, bh = 14 + lines.length * 13;
        const bx = hx + 12 + bw > plotR ? hx - 12 - bw : hx + 12;
        const by = 6;
        return h('g', { className: 'htx-pnlTip' },
          h('line', { x1: hx, y1: padT, x2: hx, y2: H - padB, stroke: 'var(--dsw-alias-border-l2, #bbb)', strokeWidth: 1, strokeDasharray: '3 3' }),
          rows.map((r) => (r.v == null ? null : h('circle', { key: r.s.date, cx: hx, cy: y(r.v), r: 2.5, fill: r.color }))),
          h('rect', { x: bx, y: by, width: bw, height: bh, rx: 4, fill: 'var(--dsw-alias-bg-card, #fff)', stroke: 'var(--dsw-alias-border-l2, #ddd)', strokeWidth: 1, opacity: 0.96 }),
          lines.map((ln, i) => h('text', { key: i, x: bx + 9, y: by + 16 + i * 13, fontSize: 10.5, fill: ln.color || 'var(--dsw-alias-label-secondary, #555)', fontWeight: ln.bold ? 600 : 400, style: { fontVariantNumeric: 'tabular-nums' } }, ln.tx)));
      })();
      return h('svg', { viewBox: `0 0 ${W} ${H}`, style: { width: '100%', height: 'auto', display: 'block' }, role: 'img', 'aria-label': '近 5 个交易日累计成交额对比图' },
        h('g', null, gridEls),
        h('g', null, lineEls),
        endPt ? h('circle', { cx: x(endPt.m), cy: y(endPt.v), r: 3, fill: INTRADAY_LATEST_COLOR, stroke: 'var(--dsw-alias-bg-card, #fff)', strokeWidth: 1 },
          h('title', null, `${latest.date} 截至 ${minuteText(endPt.m)} 累计 ${yi(endPt.v)} 亿`)) : null,
        h('g', null, xt.map(([m, lb]) => h('text', { key: lb, x: Math.min(x(m), plotR - 12), y: H - 7, textAnchor: 'middle', fontSize: 9.5, fill: 'var(--dsw-alias-label-tertiary)' }, lb))),
        tip,
        h('rect', { x: padL, y: padT, width: plotR - padL, height: H - padT - padB, fill: 'transparent', style: { cursor: 'crosshair' }, onMouseMove: onMove, onMouseLeave: () => setHov(null) }));
    }

    /** 量能页顶部卡片：近 5 个交易日「开盘起累计成交额」对比（最新交易日 vs 历史同期），数据每 60 秒自动刷新。 */
    function EnergyIntradayCard() {
      const [step, setStep] = useState(5);   // 采样粒度（分钟）：默认 5 分钟，可切 1 分钟
      const data = useData(() => api('energyIntraday'), [], { refreshMs: 60_000 });
      const v = data.value;
      const series = v?.series || [];
      const minutes = v?.minutes || [];
      const cmp = v?.compare || null;
      const latest = series.find((s) => s.isLatest) || series[series.length - 1];
      const now = new Date();
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const isToday = !!latest && latest.date === todayStr;
      // 对比基准 = 前一个交易日：最新交易日就是今天时即「昨日」，否则称「前一交易日」
      const prev = latest && series.indexOf(latest) > 0 ? series[series.indexOf(latest) - 1] : null;
      const baseLabel = isToday ? '昨日' : '前一交易日';
      const partial = !!latest && latest.coveredTo < minutes.length - 1;   // 最新交易日尚未走完（盘中）
      const trendCls = cmp?.diff == null ? '' : cmp.diff > 0 ? 'htx-up' : cmp.diff < 0 ? 'htx-down' : '';
      return h('div', { className: 'htx-card' },
        h('div', { className: 'htx-row', style: { justifyContent: 'space-between', marginBottom: 10 } },
          h('div', { className: 'htx-row', style: { margin: 0, gap: 8 } },
            h('h3', { className: 'htx-cardTitle', style: { margin: 0 } }, '分钟量能 · 近 5 个交易日累计成交额对比'),
            v?.stale ? h('span', { className: 'htx-metaWarn', title: '腾讯分钟数据源暂时没有返回最新数据，以下为最近一次成功获取的结果' }, '数据源暂未更新') : null,
            data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, '刷新失败') : null),
          h('div', { className: 'htx-row', style: { margin: 0, gap: 8 } },
            h(Seg, {
              value: step, ariaLabel: '采样粒度',
              options: [{ value: 5, label: '5 分钟' }, { value: 1, label: '1 分钟' }],
              onChange: setStep,
            }),
            h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload(), label: '立即刷新分钟量能数据' }))),
        !v
          ? (data.error ? h(ErrorBox, { error: `分钟量能暂不可用：${data.error}` }) : h(Spinner))
          : h('div', null,
            cmp ? h('div', { className: 'htx-metrics', style: { gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))' } },
              Metric(`${isToday ? '今日' : '最新交易日'}累计 · 截至 ${cmp.asOfText}`, yi(cmp.latestCum)),
              Metric(`${baseLabel}同期累计 · ${cmp.prevDate.slice(5)}`, yi(cmp.prevCum)),
              Metric(`较${baseLabel}同期（亿）`, signed(cmp.diff), trendCls),
              Metric(`较${baseLabel}同期（%）`, pctStr(cmp.diffPct), trendCls),
              Metric('量能评估', cmp.status || '-', cmp.status === '放量' ? 'htx-up' : cmp.status === '缩量' ? 'htx-down' : '')) : null,
            h('div', { className: 'htx-intraLegend' },
              [...series].reverse().map((s) => h('span', { key: s.date, className: 'htx-intraLegendItem' },
                h('i', { className: 'htx-intraSwatch', style: { background: intradayColor(series, s) } }),
                `${s.date.slice(5)}${s === latest ? (isToday ? '（今日）' : '（最新）') : s === prev ? `（${baseLabel} · 对比基准）` : ''}`,
                h('b', null, s === latest && partial ? `截至 ${cmp?.asOfText || '-'} ${yi(s.total)} 亿` : `全天 ${yi(s.total)} 亿`)))),
            h(EnergyIntradayChart, { minutes, series, step, baseLabel }),
            h('p', { className: 'htx-chartNote' },
              '曲线=当日开盘起截至该分钟的累计成交额（亿元，沪市 + 深市、不含京市——腾讯分时不提供北证50 分钟成交额，京市约占全市场 1%），最新交易日加粗，对比基准（' + baseLabel + '）为虚线，更早的交易日淡化；同一时刻曲线越高，代表成交越多。',
              '对比评估：今日累计较' + baseLabel + '同期 ±10% 记为放量/缩量，其余为平量；刚开盘时成交时间还短，对比波动较大。',
              '口径：沪市取上证指数、深市取深证综指成交额，与下方日级趋势图的沪深口径一致。',
              '由分钟数据累计的全天合计不含京市，会比下方日级表（沪深京合计）低约 1%，属正常；同期对比双方口径相同，不受影响。',
              partial ? '最新交易日的曲线盘中延伸到当前分钟，其余为历史全天。' : '',
              '数据每 60 秒自动刷新，仅供参考，不构成投资建议。')));
    }

    function EnergyView() {
      const [days, setDays] = useState(20);
      const [sort, setSort] = useState({ key: null, dir: null });
      const data = useData(() => api('energy', { days }), [days], { refreshMs: 120_000 });
      const v = data.value || {};
      const series = v.series || [];
      const st = v.stats || {};
      const sent = v.sentiment || null;     // 情绪评估（东财限流时可能缺）
      const br = v.breadth || null;         // 涨跌家数

      // 情绪指针位置：分数 0-100 映射到三段区条（0-1万 谨慎 | 1-1.5万 过渡 | 1.5万+ 参与）
      // 用 8000~18000 亿量程把「定档依据金额」定位到区条上：收盘后=当日合计，盘中=近 5 日日均（今日未收盘）；情绪分做指针颜色
      const needlePct = (() => {
        const a = st.intraday ? st.ma5 : st.total;
        if (a == null) return null;
        const lo = 8000, hi = 18000;
        return Math.max(0, Math.min(100, ((a - lo) / (hi - lo)) * 100));
      })();
      const zoneColor = sent ? (sent.zone.key === 'caution' ? 'var(--dsw-alias-state-success-primary)' : sent.zone.key === 'neutral' ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-error-primary)') : 'var(--dsw-alias-label-tertiary)';
      const sentLabelCls = sent ? (sent.score >= 60 ? 'htx-up' : sent.score <= 35 ? 'htx-down' : '') : '';

      const columns = [
        {
          label: '日期',
          render: (r) => h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, r.date,
            r.partial ? h('span', { className: 'htx-badge htx-badgeFlat', style: { marginLeft: 6 }, title: '盘中：合计为截至当前时刻的累计值，不计入较前日与区间统计' }, `盘中截至 ${r.asOfText || '-'}`) : null),
        },
        { label: '沪市(亿)', render: (r) => yi(r.sh), align: 'right' },
        { label: '深市(亿)', render: (r) => yi(r.sz), align: 'right' },
        { label: '京市(亿)', render: (r) => yi(r.bj), align: 'right', headerTitle: '北证50成分股成交额（京市口径）' },
        {
          label: '合计(亿)', headerTitle: '沪市 + 深市 + 京市', align: 'right', sortable: true,
          render: (r) => h('span', { style: { fontWeight: 600 } }, yi(r.total)),
          sortValue: (r) => r.total ?? null,
        },
        {
          label: '较前日(亿)', align: 'right', sortable: true,
          render: (r) => signed(r.delta),
          className: (r) => (r.delta == null ? '' : r.delta > 0 ? 'htx-up' : r.delta < 0 ? 'htx-down' : ''),
          sortValue: (r) => r.delta ?? null,
        },
        { label: '上证涨跌', align: 'right', render: (r) => pctStr(r.pctSh), className: (r) => (r.pctSh == null ? '' : r.pctSh >= 0 ? 'htx-up' : 'htx-down') },
        { label: '创业板涨跌', align: 'right', render: (r) => pctStr(r.pctCyb), className: (r) => (r.pctCyb == null ? '' : r.pctCyb >= 0 ? 'htx-up' : 'htx-down') },
        { label: '科创50涨跌', align: 'right', render: (r) => pctStr(r.pctKc), className: (r) => (r.pctKc == null ? '' : r.pctKc >= 0 ? 'htx-up' : 'htx-down') },
      ];

      const onSortChange = (key) => setSort((s) => (
        s.key !== key ? { key, dir: 'desc' } : s.dir === 'desc' ? { key, dir: 'asc' } : { key: null, dir: null }
      ));
      const sortCol = sort.key && sort.dir ? columns.find((c) => c.label === sort.key) : null;
      const rows = [...series].reverse();   // 最新交易日在前
      const displayRows = sortCol && sortCol.sortValue
        ? [...rows].sort((a, b) => {
            const va = sortCol.sortValue(a), vb = sortCol.sortValue(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return sort.dir === 'asc' ? va - vb : vb - va;
          })
        : rows;

      const statusClass = st.status === '放量' ? ' htx-badgeUp' : st.status === '缩量' ? ' htx-badgeDown' : st.status === '平量' ? ' htx-badgeFlat' : ' htx-badgeFlat';
      const metric = Metric;   // 指标卡（与分钟量能卡片共用）

      return h('div', null,
        // 分钟量能置于页面最上方，且独立于日级数据：日级数据加载中或失败时它仍可查看
        h(EnergyIntradayCard),
        h('div', { className: 'htx-toolbar' },
          h(Field, { label: '区间' },
            h(Seg, {
              value: days, ariaLabel: '统计区间',
              options: [{ value: 20, label: '近20日' }, { value: 40, label: '近40日' }, { value: 60, label: '近60日' }],
              onChange: setDays,
            })),
          h('span', { className: 'htx-meta' },
            // 盘中：今日未收盘，不与全天口径比较，改看「今日累计 vs 昨日同一时刻」；收盘后才是全天对比
            st.intraday
              ? `实时量能 · ${st.status || '-'}${st.sameTime ? `（截至 ${st.asOfText}，较昨日同期 ${pctStr(st.sameTime.diffPct)}${st.sameTime.stale ? '；分钟数据源暂未更新' : ''}）` : '（今日未收盘，昨日同期数据暂缺）'}`
              : st.status ? `量能状态 · ${st.status}${st.vsMa5Pct != null ? `（较5日均额 ${pctStr(st.vsMa5Pct)}）` : ''}` : '量能状态 · -',
            data.updatedAt ? ` · ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
            data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, ' · 刷新失败') : null),
          h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload(), label: '立即刷新量能数据' })),

        data.value == null
          ? (data.error ? h(ErrorBox, { error: data.error }) : h(Spinner))
          : h('div', null,
            // ===== 情绪仪表（看长做短 · 量能是唯一参考指标）=====
            sent ? h('div', { className: 'htx-sentWrap' },
              h('div', { className: 'htx-sentHead' },
                h('span', { className: 'htx-sentScore ' + sentLabelCls, title: '综合情绪分：量能40% + 涨跌家数35% + 涨停跌停25%' }, sent.score),
                h('div', { style: { flex: 1 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                    h('b', { style: { fontSize: 14 } }, sent.label),
                    h('span', {
                      className: 'htx-badge' + statusClass,
                      title: st.intraday ? '盘中：今日尚未收盘，档位按近 5 个已收盘交易日的日均成交额判定' : '',
                    }, `量能${sent.zone.label}`)),
                  h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', marginTop: 2 } },
                    st.intraday
                      ? `今日截至 ${st.asOfText || '-'} ${yi(st.total)} 亿${st.sameTime ? ` · 较昨日同期 ${pctStr(st.sameTime.diffPct)}` : ''} · 近5日日均 ${yi(st.ma5)} 亿（定档依据）`
                      : `沪深京合计 ${yi(sent.latestAmount)} 亿 · 5日均 ${yi(sent.ma5Amount)} 亿（${pctStr(sent.vsMa5Pct)}）`))),
              // 三档区条：谨慎区(0-1万) | 过渡区(1-1.5万) | 参与区(1.5万+)
              needlePct != null ? h('div', null,
                h('div', { className: 'htx-sentZone' },
                  h('div', { className: 'htx-sentZoneSeg', style: { width: '20%', background: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, transparent)' } }),
                  h('div', { className: 'htx-sentZoneSeg', style: { width: '30%', background: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, transparent)' } }),
                  h('div', { className: 'htx-sentZoneSeg', style: { width: '50%', background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent)' } }),
                  h('div', { className: 'htx-sentNeedle', style: { left: `calc(${needlePct.toFixed(1)}% - 1px)`, background: zoneColor }, title: st.intraday ? '盘中：指针位置为近 5 个已收盘交易日的日均成交额' : '' })),
                h('div', { className: 'htx-sentScale' },
                  h('span', null, '8千'),
                  h('span', null, '1万亿 · 谨慎区线'),
                  h('span', null, '1.5万亿 · 参与区线'),
                  h('span', null, '1.8万亿+'))) : null,
              // 涨跌家数对比条
              br ? h('div', { style: { marginTop: 10 } },
                h('div', { className: 'htx-breadthBar', title: `上涨 ${br.up} / 平盘 ${br.flat} / 下跌 ${br.down}` },
                  h('div', { className: 'htx-breadthUp', style: { width: `${br.up / Math.max(1, br.total) * 100}%` } }, br.up),
                  h('div', { className: 'htx-breadthFlat', style: { width: `${Math.max(2, br.flat / Math.max(1, br.total) * 100)}%` } }, br.flat),
                  h('div', { className: 'htx-breadthDown', style: { width: `${br.down / Math.max(1, br.total) * 100}%` } }, br.down)),
                h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--dsw-alias-label-tertiary)', marginTop: 3 } },
                  h('span', { className: 'htx-up' }, `上涨 ${br.up}`),
                  h('span', null, `平 ${br.flat}`),
                  h('span', { className: 'htx-down' }, `下跌 ${br.down}`),
                  h('span', null, `涨停 ${br.limitUp ?? '-'} · 跌停 ${br.limitDown ?? '-'}`))) : null,
              // 操作参考：看长做短总纲 + 三档规则（当前档高亮）
              h('div', { className: 'htx-sentHints' },
                h('div', { style: { marginBottom: 2 } },
                  h('b', null, '看长做短，量能是唯一参考指标。'),
                  st.intraday ? '当前档位（按近 5 日日均）：' : '当前档位：',
                  h('b', { className: sent.zone.key === 'caution' ? 'htx-down' : sent.zone.key === 'active' ? 'htx-up' : '' },
                    sent.zone.label),
                  sent.zone.sustained ? '（持续）' : ''),
                h('ul', { className: 'htx-rulesList' },
                  h('li', { className: sent.zone.key === 'caution' ? 'hot' : '' },
                    h('span', { className: 'htx-ruleTag htx-ruleCaution' }, '谨慎区'),
                    h('span', null, '日均成交额 ', h('b', null, '1 万亿以下'), '——', h('span', { className: sent.zone.key === 'caution' ? 'htx-warnText' : '' }, '尽量减少仓位'), '。')),
                  h('li', { className: sent.zone.key === 'neutral' ? 'hot' : '' },
                    h('span', { className: 'htx-ruleTag htx-ruleNeutral' }, '过渡区'),
                    h('span', null, h('b', null, '1.5 万亿以上'), '是', h('b', null, '适度参与区'), '，赛道股结构性行情。')),
                  h('li', { className: sent.zone.key === 'active' ? 'hot' : '' },
                    h('span', { className: 'htx-ruleTag htx-ruleActive' }, '参与区'),
                    h('span', null, h('b', null, '1.5 万亿以上'), '，能持续是', h('b', null, '强力做多区'), '；不能持续则', h('span', { className: sent.zone.key === 'active' && !sent.zone.sustained ? 'htx-warnText' : '' }, '警惕短期头部'), '。'))),
                h('div', { style: { marginTop: 6, color: 'var(--dsw-alias-label-tertiary)' } }, '市场不断变化，量能指标也不能绝对化，根据市场变化做调整。本参考不构成投资建议。'))) : null,

            h('div', { className: 'htx-card' },
              h('div', { className: 'htx-row', style: { justifyContent: 'space-between', marginBottom: 10 } },
                h('div', { className: 'htx-row', style: { margin: 0, gap: 8 } },
                  h('h3', { className: 'htx-cardTitle', style: { margin: 0 } }, 'A股量能趋势 · 沪深京合计成交额'),
                  h('span', { className: 'htx-badge' + statusClass, title: v.notes?.status || '' }, st.status || '-')),
                h('span', { className: 'htx-meta', style: { marginLeft: 0 } }, `最新交易日 ${st.date || '-'}${st.intraday ? ` · 盘中截至 ${st.asOfText || '-'}` : ''}`)),

              h('div', { className: 'htx-metrics', style: { gridTemplateColumns: 'repeat(auto-fill,minmax(112px,1fr))' } },
                metric(st.intraday ? '今日累计（亿）' : '最新合计（亿）', yi(st.total)),
                st.intraday
                  // 盘中：今日未收盘，「较前日」没有意义，改看今日累计较昨日同一时刻的偏离
                  ? metric('较昨日同期', pctStr(st.sameTime?.diffPct),
                    st.sameTime?.diff == null ? '' : st.sameTime.diff > 0 ? 'htx-up' : st.sameTime.diff < 0 ? 'htx-down' : '')
                  : metric('较前日（亿）', signed(st.delta), st.delta == null ? '' : st.delta > 0 ? 'htx-up' : st.delta < 0 ? 'htx-down' : ''),
                metric(st.intraday ? '近5日日均（亿）' : '5日均额（亿）', yi(st.ma5)),
                metric('区间均额（亿）', yi(st.rangeAvg)),
                metric('区间最高（亿）', yi(st.rangeMax)),
                metric('区间最低（亿）', yi(st.rangeMin)),
                metric('上证涨跌', pctStr(st.pctSh), st.pctSh == null ? '' : st.pctSh >= 0 ? 'htx-up' : 'htx-down'),
                metric('创业板涨跌', pctStr(st.pctCyb), st.pctCyb == null ? '' : st.pctCyb >= 0 ? 'htx-up' : 'htx-down'),
                metric('科创50涨跌', pctStr(st.pctKc), st.pctKc == null ? '' : st.pctKc >= 0 ? 'htx-up' : 'htx-down'),
                br ? metric('上涨家数', String(br.up), 'htx-up') : null,
                br ? metric('下跌家数', String(br.down), 'htx-down') : null,
                br ? metric('涨停 / 跌停', `${br.limitUp ?? '-'} / ${br.limitDown ?? '-'}`) : null),

              h(EnergyChart, { series }),
              h('p', { className: 'htx-chartNote' },
                '柱=沪深京合计成交额（亿元），', h('b', null, '红'), '=上证收涨、', h('b', null, '绿'), '=上证收跌；折线=MA5（5 日移动均额）。',
                '口径：沪市取上证指数成交额、深市取深证综指成交额、京市取北证50成分股成交额（北交所无全市场指数）；盘中最新一根为当日至今的累计值（半透明虚线柱，不计入 MA5 与区间统计，全天对比收盘后才有意义）。',
                '数据每 60 秒自动刷新，仅供参考，不构成投资建议。')),

            h('div', { className: 'htx-card', style: { paddingTop: 10 } },
              h(DataTable, { columns, rows: displayRows, getKey: (r) => r.date, sort, onSortChange }))));
    }

    // ---------- 强势股 ----------
    const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

    function PowerfulView() {
      const [date, setDate] = useState('');           // '' = 最新交易日
      const [sort, setSort] = useState({ key: null, dir: null });
      const [addedFlash, setAddedFlash] = useState({});
      const data = useData(() => api('powerful', date ? { date } : {}), [date], { refreshMs: 120_000 });
      const v = data.value || {};
      const items = v.items || [];
      const st = v.stats || {};
      const dates = v.dates || [];
      const isLatest = !date || date === (dates.find((d) => d.isLatest)?.date || '');

      const [adding, setAdding] = useState(null);
      const quickAdd = async (code) => {
        const c = String(code ?? '').trim();
        if (!/^\d{6}$/.test(c)) { notifyError(`无效代码：${code}`); return; }
        if (adding === c) return;
        setAdding(c);
        try {
          const res = await api('watchlist.add', { symbols: [c] });
          if (res.added?.length) {
            const it = res.added[0];
            notifyOk(`已加入自选：${it.name || ''}(${c})`);
            setAddedFlash((f) => ({ ...f, [c]: 'added' }));
          } else {
            notifyWarn(`${res.existed?.[0]?.name || c} 已在自选`);
            setAddedFlash((f) => ({ ...f, [c]: 'exists' }));
          }
        } catch (e) { notifyError(`加入自选失败：${e.message}`); }
        finally { window.setTimeout(() => setAdding(null), 600); }
      };

      const columns = [
        { label: '代码', render: (r) => h('span', { style: { fontWeight: 600 } }, r.code) },
        { label: '名称', render: (r) => r.name },
        {
          label: '当日涨幅', align: 'right', sortable: true,
          render: (r) => `${r.pct > 0 ? '+' : ''}${r.pct}%`,
          className: () => 'htx-up',
          sortValue: (r) => r.pct ?? null,
          headerTitle: isLatest ? '实时涨跌幅（盘中变化）' : '当日涨幅（前复权收盘价计算）',
        },
        {
          label: '涨停', align: 'right', sortable: true,
          render: (r) => (r.zt ? (r.zt.lbc > 1 ? `${r.zt.lbc}连板` : '涨停') : '-'),
          sortValue: (r) => (r.zt?.lbc ?? 1) || 1,
          headerTitle: '东财涨停池：连板数',
        },
        { label: '首封时间', align: 'right', render: (r) => r.zt?.fbt || '-' },
        { label: '行业', render: (r) => r.industry || '-' },
        {
          label: '最新涨跌幅', align: 'right', sortable: true,
          render: (r) => (r.latestPct == null ? '-' : `${r.latestPct >= 0 ? '+' : ''}${r.latestPct}%`),
          className: (r) => (r.latestPct == null ? '' : r.latestPct >= 0 ? 'htx-up' : 'htx-down'),
          sortValue: (r) => r.latestPct ?? null,
          headerTitle: '该股当前实时涨跌幅（隔日视角）',
        },
        {
          label: '', render: (r) => {
            const c = String(r.code);
            const flash = addedFlash[c];
            const isBusy = adding === c;
            return h('button', {
              className: 'htx-btn htx-btnSm' + (flash === 'added' ? ' htx-btnOk' : '') + (flash === 'exists' ? ' htx-btnDim' : ''),
              style: flash ? { opacity: 0.75 } : undefined,
              disabled: isBusy,
              title: flash === 'added' ? '已加入自选' : flash === 'exists' ? '已在自选中' : '点击加入自选',
              onClick: () => quickAdd(c),
            }, isBusy ? '加入中…' : flash === 'added' ? '✓ 已加' : flash === 'exists' ? '已在' : '+ 自选');
          },
        },
      ];

      const onSortChange = (key) => setSort((s) => (
        s.key !== key ? { key, dir: 'desc' } : s.dir === 'desc' ? { key, dir: 'asc' } : { key: null, dir: null }
      ));
      const sortCol = sort.key && sort.dir ? columns.find((c) => c.label === sort.key) : null;
      const displayRows = sortCol && sortCol.sortValue
        ? [...items].sort((a, b) => {
            const va = sortCol.sortValue(a), vb = sortCol.sortValue(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return sort.dir === 'asc' ? va - vb : vb - va;
          })
        : items;

      const pctStr = (x) => (x == null ? '-' : `${x > 0 ? '+' : ''}${x}%`);
      const active = date || dates.find((d) => d.isLatest)?.date || '';

      return h('div', { className: 'htx-split' },
        // 左侧日期导航（最近10个交易日，最新在最上）
        h('div', { className: 'htx-dateNav', role: 'navigation', 'aria-label': '交易日列表' },
          h('span', { className: 'htx-fieldLabel', style: { padding: '0 4px 2px' } }, '交易日'),
          dates.map((d) => h('button', {
            key: d.date,
            type: 'button',
            className: 'htx-dateNavBtn' + (active === d.date ? ' htx-dateNavOn' : ''),
            onClick: () => setDate(d.isLatest ? '' : d.date),
            title: d.isLatest ? '最新交易日（盘中实时）' : `${d.date} 强势股`,
          },
            h('span', { className: 'htx-dateNavDate' }, d.date.slice(5), h('span', { className: 'htx-dateNavWk' }, ' ' + WEEK[d.date ? new Date(d.date + 'T00:00:00').getDay() : 0])),
            d.isLatest
              ? h('span', { className: 'htx-dateNavCnt' }, '实时')
              : h('span', { className: 'htx-dateNavCnt' }, d.count != null ? `${d.count}只` : '·'))),
          h('span', { className: 'htx-dateNavHint' }, '点击日期切换；历史日期首次打开需扫描全市场日K（约20秒），结果缓存后秒出')),

        // 右侧内容
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { className: 'htx-toolbar' },
            h('div', { className: 'htx-row', style: { marginBottom: 0 } },
              h('h3', { className: 'htx-cardTitle', style: { margin: 0 } }, `强势股 · ${v.date || '加载中'}`),
              isLatest
                ? h('span', { className: 'htx-badge htx-badgeUp' }, '盘中实时')
                : h('span', { className: 'htx-badge htx-badgeFlat' }, '已收盘'),
              v.pct ? h('span', { className: 'htx-meta', style: { marginLeft: 0 } }, `当日涨幅 > ${v.pct}%`) : null),
            h('span', { className: 'htx-meta' },
              `强势 ${items.length} 只 · 涨停 ${st.ztCount ?? 0} · 最高连板 ${st.maxLbc ?? '-'} · 平均涨幅 ${pctStr(st.avgPct)}`,
              data.updatedAt ? ` · ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
              data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, ' · 刷新失败') : null),
            h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload(), label: '立即刷新强势股' })),

          data.value == null
            ? (data.error ? h(ErrorBox, { error: data.error }) : h(Spinner))
            : h('div', null,
              !items.length ? h(Empty, { text: `${v.date} 没有涨幅超过 ${v.pct}% 的股票` })
                : h(DataTable, { columns, rows: displayRows, getKey: (r) => r.code, sort, onSortChange }),
              h('p', { className: 'htx-chartNote' },
                isLatest
                  ? '最新交易日为盘中实时数据（60 秒自动刷新），收盘后自动定稿缓存；「涨停 / 连板」来自东财涨停池。'
                  : '历史日期由前复权日K计算（当日收盘 / 前一日收盘 − 1），结果已缓存；「最新涨跌幅」为该股当前实时涨跌。',
                ' 强势股仅供短线情绪观察，不构成投资建议。'))));
    }

    // ---------- 涨停板 ----------
    const BOARD_CN = ['', '首', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    const boardLabel = (n) => {
      const k = Number(n);
      if (!Number.isFinite(k) || k < 1) return '未知';
      return k <= 10 ? `${BOARD_CN[k]}板` : `${k}连板`;
    };

    function LimitUpView() {
      const [date, setDate] = useState('');           // '' = 最新交易日
      const [board, setBoard] = useState(null);       // null = 全部连板梯队
      const [sort, setSort] = useState({ key: null, dir: null });
      const [adding, setAdding] = useState(null);
      const [addedFlash, setAddedFlash] = useState({});
      const data = useData(() => api('limitup', date ? { date } : {}), [date], { refreshMs: 60_000 });
      const v = data.value || {};
      const items = v.items || [];
      const groups = v.groups || [];
      const st = v.stats || {};
      const dates = v.dates || [];
      const latestDate = dates.find((d) => d.isLatest)?.date || '';
      const active = date || latestDate;
      const isLatest = !date || !latestDate || date === latestDate;

      const quickAdd = async (code) => {
        const c = String(code ?? '').trim();
        if (!/^\d{6}$/.test(c)) { notifyError(`无效代码：${code}`); return; }
        if (adding === c) return;
        setAdding(c);
        try {
          const res = await api('watchlist.add', { symbols: [c] });
          if (res.added?.length) {
            notifyOk(`已加入自选：${res.added[0].name || ''}(${c})`);
            setAddedFlash((f) => ({ ...f, [c]: 'added' }));
          } else {
            notifyWarn(`${res.existed?.[0]?.name || c} 已在自选`);
            setAddedFlash((f) => ({ ...f, [c]: 'exists' }));
          }
        } catch (e) { notifyError(`加入自选失败：${e.message}`); }
        finally { window.setTimeout(() => setAdding(null), 600); }
      };

      const metric = (label, value, cls) => h('div', { className: 'htx-metric' },
        h('p', { className: 'htx-metricLabel' }, label),
        h('p', { className: 'htx-metricValue' + (cls ? ' ' + cls : '') }, value));

      const columns = [
        { label: '代码', render: (r) => h('span', { style: { fontWeight: 600 } }, r.code) },
        { label: '名称', render: (r) => r.name },
        {
          label: '连板', align: 'right', sortable: true,
          render: (r) => h('span', {
            className: 'htx-badge' + ((r.lbc || 1) > 1 ? ' htx-badgeUp' : ' htx-badgeFlat'),
            title: (r.lbc || 1) > 1 ? `连续 ${r.lbc} 个交易日涨停` : '当日首次涨停',
          }, boardLabel(r.lbc || 1)),
          className: (r) => (Number(r.lbc || 1) > 1 ? 'htx-up' : ''),
          sortValue: (r) => r.lbc || 1,
          headerTitle: '东财涨停池 lbc：当前连续涨停板数（非区间累计板数）',
        },
        { label: '现价', align: 'right', sortable: true, render: (r) => r.price ?? '-', sortValue: (r) => r.price ?? null },
        {
          label: '涨幅', align: 'right', sortable: true,
          render: (r) => (r.pct == null ? '-' : `${r.pct > 0 ? '+' : ''}${r.pct}%`),
          className: () => 'htx-up', sortValue: (r) => r.pct ?? null,
        },
        { label: '成交额(亿)', align: 'right', sortable: true, render: (r) => r.amountYi ?? '-', sortValue: (r) => r.amountYi ?? null },
        { label: '换手%', align: 'right', sortable: true, render: (r) => r.turnover ?? '-', sortValue: (r) => r.turnover ?? null },
        { label: '首封', align: 'right', render: (r) => r.fbt || '-', headerTitle: '首次封板时间' },
        { label: '最后封板', align: 'right', render: (r) => r.lbt || '-' },
        {
          label: '炸板', align: 'right', sortable: true,
          render: (r) => (r.zbc == null ? '-' : r.zbc > 0 ? h('span', { className: 'htx-down', title: '盘中曾打开涨停' }, String(r.zbc)) : '0'),
          sortValue: (r) => r.zbc ?? null,
          headerTitle: '盘中打开涨停次数（0 = 一字/硬板未开板）',
        },
        { label: '封单(万)', align: 'right', sortable: true, render: (r) => (r.fundWan == null ? '-' : r.fundWan.toLocaleString('zh-CN')), sortValue: (r) => r.fundWan ?? null },
        { label: '流通市值(亿)', align: 'right', sortable: true, render: (r) => r.floatMcapYi ?? '-', sortValue: (r) => r.floatMcapYi ?? null },
        { label: '行业', render: (r) => r.industry || '-' },
        {
          label: '', render: (r) => {
            const c = String(r.code);
            const flash = addedFlash[c];
            const isBusy = adding === c;
            return h('button', {
              className: 'htx-btn htx-btnSm' + (flash === 'added' ? ' htx-btnOk' : '') + (flash === 'exists' ? ' htx-btnDim' : ''),
              style: flash ? { opacity: 0.75 } : undefined,
              disabled: isBusy,
              title: flash === 'added' ? '已加入自选' : flash === 'exists' ? '已在自选中' : '点击加入自选',
              onClick: () => quickAdd(c),
            }, isBusy ? '加入中…' : flash === 'added' ? '✓ 已加' : flash === 'exists' ? '已在' : '+ 自选');
          },
        },
      ];

      const onSortChange = (key) => setSort((s) => (
        s.key !== key ? { key, dir: 'desc' } : s.dir === 'desc' ? { key, dir: 'asc' } : { key: null, dir: null }
      ));
      const sortCol = sort.key && sort.dir ? columns.find((c) => c.label === sort.key) : null;
      const filtered = board == null ? items : items.filter((r) => (r.lbc || 1) === board);
      const displayRows = sortCol && sortCol.sortValue
        ? [...filtered].sort((a, b) => {
            const va = sortCol.sortValue(a), vb = sortCol.sortValue(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return sort.dir === 'asc' ? va - vb : vb - va;
          })
        : [...filtered].sort((a, b) => (b.lbc || 1) - (a.lbc || 1) || String(a.fbt || '').localeCompare(String(b.fbt || '')));

      return h('div', { className: 'htx-split' },
        // 左侧交易日导航（涨停家数）
        h('div', { className: 'htx-dateNav', role: 'navigation', 'aria-label': '交易日列表' },
          h('span', { className: 'htx-fieldLabel', style: { padding: '0 4px 2px' } }, '交易日'),
          dates.map((d) => h('button', {
            key: d.date,
            type: 'button',
            className: 'htx-dateNavBtn' + (active === d.date ? ' htx-dateNavOn' : ''),
            onClick: () => { setDate(d.isLatest ? '' : d.date); setBoard(null); },
            title: d.isLatest ? '最新交易日（盘中实时）' : `${d.date} 涨停板`,
          },
            h('span', { className: 'htx-dateNavDate' }, d.date.slice(5), h('span', { className: 'htx-dateNavWk' }, ' ' + WEEK[new Date(d.date + 'T00:00:00').getDay()])),
            d.isLatest
              ? h('span', { className: 'htx-dateNavCnt' }, '实时')
              : h('span', { className: 'htx-dateNavCnt' }, d.count != null ? `${d.count}只` : '·'))),
          h('span', { className: 'htx-dateNavHint' }, '点击日期切换；数据源为东财涨停看板，历史日期为收盘定稿数据')),

        // 右侧内容
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { className: 'htx-toolbar' },
            h('div', { className: 'htx-row', style: { marginBottom: 0 } },
              h('h3', { className: 'htx-cardTitle', style: { margin: 0 } }, `涨停板 · ${v.date || '加载中'}`),
              isLatest
                ? h('span', { className: 'htx-badge htx-badgeUp' }, '盘中实时')
                : h('span', { className: 'htx-badge htx-badgeFlat' }, '已收盘')),
            h('span', { className: 'htx-meta' },
              `涨停 ${items.length} 只 · 首板 ${st.firstCount ?? 0} · 连板 ${st.againCount ?? 0} · 最高 ${st.maxBoard || '-'}`,
              data.updatedAt ? ` · ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
              data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, ' · 刷新失败') : null),
            h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload(), label: '立即刷新涨停板' })),

          data.value == null
            ? (data.error ? h(ErrorBox, { error: data.error }) : h(Spinner))
            : h('div', null,
              h('div', { className: 'htx-metrics' },
                metric('涨停家数', String(st.count ?? 0)),
                metric('首板', String(st.firstCount ?? 0)),
                metric('连板(≥2板)', String(st.againCount ?? 0), 'htx-up'),
                metric('最高板', st.maxBoard || '-', 'htx-up'),
                metric('曾炸板', String(st.brokenCount ?? 0)),
                metric('平均封单(万)', st.avgFundWan == null ? '-' : st.avgFundWan.toLocaleString('zh-CN')),
                metric('封单合计(亿)', st.totalFundYi == null ? '-' : String(st.totalFundYi))),

              // 连板梯队：点击筛选
              groups.length ? h('div', { className: 'htx-catChips', role: 'group', 'aria-label': '连板梯队筛选' },
                h('button', {
                  type: 'button', className: 'htx-catChip', 'aria-pressed': board == null,
                  onClick: () => setBoard(null),
                }, '全部 ', h('b', null, String(items.length))),
                groups.map((g) => h('button', {
                  key: g.lbc, type: 'button', className: 'htx-catChip', 'aria-pressed': board === g.lbc,
                  onClick: () => setBoard(board === g.lbc ? null : g.lbc),
                  title: `${g.label}：${g.count} 只（点击筛选）`,
                }, g.label, ' ', h('b', null, String(g.count))))) : null,

              !displayRows.length ? h(Empty, { text: `${v.date} 没有涨停股票` })
                : h('div', { className: 'htx-card', style: { padding: 0, overflowX: 'auto' } },
                  h(DataTable, { columns, rows: displayRows, getKey: (r) => r.code, sort, onSortChange })),

              h('p', { className: 'htx-chartNote' },
                '数据源：东方财富涨停看板。', h('b', null, '连板'), '按当前连续涨停板数（lbc）分组，1 板=首板、2 板=二板…；',
                h('b', null, '炸板'), '为盘中打开涨停次数，', h('b', null, '封单'), '为收盘/当前封单资金。',
                isLatest ? ' 最新交易日为盘中实时数据（60 秒自动刷新），可能开板或新增，收盘后定稿。' : ' 历史日期为收盘定稿数据。',
                ' 涨停板仅供短线情绪观察，不构成投资建议。'))));
    }

    // ---------- 盘前竞价 ----------
    function AuctionView() {
      const [date, setDate] = useState('');           // '' = 最新交易日
      const [view, setView] = useState('abnormal');   // 异动分区
      const [sort, setSort] = useState({ key: null, dir: null });
      const data = useData(() => api('auction', date ? { date } : {}), [date], { refreshMs: 30_000 });
      const v = data.value || {};
      const items = v.items || [];
      const st = v.stats || {};
      const dates = v.dates || [];
      const dist = v.distribution || [];
      const indices = v.indices || [];
      const watchlist = v.watchlist || [];
      const compare = v.compare || null;
      const latestDate = dates.find((d) => d.isLatest)?.date || '';
      const active = date || latestDate;
      const hasVolume = st.hasVolume !== false;
      const isLive = v.phase === 'live';
      const { adding, quickAdd } = useQuickAdd();

      const aucPct = (x) => (x == null ? '-' : `${x > 0 ? '+' : ''}${x}%`);
      const cls = (x) => (x == null ? '' : x > 0 ? 'htx-up' : x < 0 ? 'htx-down' : '');
      const metric = (label, value, c) => h('div', { className: 'htx-metric' },
        h('p', { className: 'htx-metricLabel' }, label),
        h('p', { className: 'htx-metricValue' + (c ? ' ' + c : '') }, value));

      const VIEWS = [
        { value: 'abnormal', label: '全部异动', test: (r) => Math.abs(r.openPct ?? 0) >= 3 || r.orderRatio != null && Math.abs(r.orderRatio) >= 50 },
        { value: 'up3', label: '抢筹 ≥3%', test: (r) => r.openPct >= 3 },
        { value: 'down3', label: '砸盘 ≤-3%', test: (r) => r.openPct <= -3 },
        { value: 'limitup', label: '竞价涨停', test: (r) => r.openPct >= (String(r.code).startsWith('4') || String(r.code).startsWith('8') || String(r.code).startsWith('92') ? 29.8 : /^(300|301|688|689)/.test(String(r.code)) ? 19.8 : 9.8) },
        { value: 'limitdown', label: '竞价跌停', test: (r) => r.openPct <= -(String(r.code).startsWith('4') || String(r.code).startsWith('8') || String(r.code).startsWith('92') ? 29.8 : /^(300|301|688|689)/.test(String(r.code)) ? 19.8 : 9.8) },
        { value: 'watch', label: '我的自选', test: (r) => watchlist.some((w) => w.code === r.code) },
        { value: 'all', label: '全市场', test: () => true },
      ];
      const curView = VIEWS.find((x) => x.value === view) || VIEWS[0];

      const columns = [
        { label: '代码', render: (r) => h('span', { style: { fontWeight: 600 } }, r.code) },
        { label: '名称', render: (r) => r.name },
        { label: '昨收', align: 'right', render: (r) => fmt(r.prevClose) },
        { label: '竞价格', align: 'right', sortable: true, render: (r) => fmt(r.open), sortValue: (r) => r.open ?? null, headerTitle: '9:15–9:25 集合竞价的虚拟开盘参考价；9:25 后为定格开盘价' },
        {
          label: '竞价涨幅', align: 'right', sortable: true,
          render: (r) => aucPct(r.openPct), className: (r) => cls(r.openPct), sortValue: (r) => r.openPct ?? null,
          headerTitle: '竞价格相对昨收的涨跌幅 =（竞价格 − 昨收）/ 昨收',
        },
        {
          label: '竞价量(手)', align: 'right', sortable: true,
          render: (r) => (r.volume == null ? '-' : Number(r.volume).toLocaleString('zh-CN')),
          sortValue: (r) => r.volume ?? null,
          headerTitle: hasVolume ? '集合竞价撮合量（手），9:25 定格' : '重建快照无法回溯竞价量',
        },
        {
          label: '竞价额(万)', align: 'right', sortable: true,
          render: (r) => (r.amount == null ? '-' : (r.amount / 1e4).toLocaleString('zh-CN', { maximumFractionDigits: 1 })),
          sortValue: (r) => r.amount ?? null, headerTitle: '集合竞价成交额（万元）',
        },
        {
          label: '委比%', align: 'right', sortable: true, headerTitle: '五档委托（买盘−卖盘）/（买盘+卖盘）×100，正值为买盘占优',
          render: (r) => (r.orderRatio == null ? '-' : `${r.orderRatio > 0 ? '+' : ''}${r.orderRatio}%`),
          className: (r) => cls(r.orderRatio), sortValue: (r) => r.orderRatio ?? null,
        },
        {
          label: '委差(手)', align: 'right', sortable: true, headerTitle: '五档买量 − 五档卖量（手），近似未匹配买盘',
          render: (r) => (r.unmatched == null ? '-' : Number(r.unmatched).toLocaleString('zh-CN')),
          className: (r) => cls(r.unmatched), sortValue: (r) => r.unmatched ?? null,
        },
        { label: '行业', render: (r) => r.industry || '-' },
        {
          label: '', render: (r) => h('button', {
            type: 'button', className: 'htx-btn htx-btnSm', disabled: adding === r.code,
            title: `把 ${r.name}(${r.code}) 加入自选`, onClick: () => quickAdd(r.code),
          }, adding === r.code ? '加入中…' : '+ 自选'),
        },
      ];
      const onSortChange = (key) => setSort((s) => (
        s.key !== key ? { key, dir: 'desc' } : s.dir === 'desc' ? { key, dir: 'asc' } : { key: null, dir: null }
      ));
      const sortCol = sort.key && sort.dir ? columns.find((c) => c.label === sort.key) : null;
      const filtered = items.filter(curView.test);
      const displayRows = sortCol && sortCol.sortValue
        ? [...filtered].sort((a, b) => {
            const va = sortCol.sortValue(a), vb = sortCol.sortValue(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return sort.dir === 'asc' ? va - vb : vb - va;
          })
        : [...filtered].sort((a, b) => Math.abs(b.openPct ?? -999) - Math.abs(a.openPct ?? -999));

      const maxCnt = Math.max(1, ...dist.map((d) => d.count || 0));
      const bandCls = (label) => label.startsWith('-') || label.startsWith('<') ? 'htx-aucBandDn' : label.startsWith('≥') || /^[0-9]/.test(label) ? 'htx-aucBandUp' : 'htx-aucBandFlat';

      const emptyNote = v.missingSnapshot
        ? `${active} 未采集个股竞价快照（本功能上线后每日 09:25 自动落库）。上方四大指数竞价涨跌仍可复盘。`
        : `${active} 暂无${curView.label}股票`;

      return h('div', { className: 'htx-split' },
        // 左侧交易日导航
        h('div', { className: 'htx-dateNav', role: 'navigation', 'aria-label': '交易日列表' },
          h('span', { className: 'htx-fieldLabel', style: { padding: '0 4px 2px' } }, '交易日'),
          dates.map((d) => h('button', {
            key: d.date, type: 'button',
            className: 'htx-dateNavBtn' + (active === d.date ? ' htx-dateNavOn' : ''),
            onClick: () => { setDate(d.isLatest ? '' : d.date); setSort({ key: null, dir: null }); },
            title: d.isLatest ? '最新交易日（竞价时段实时）' : `${d.date} 盘前竞价`,
          },
            h('span', { className: 'htx-dateNavDate' }, d.date.slice(5), h('span', { className: 'htx-dateNavWk' }, ' ' + WEEK[new Date(d.date + 'T00:00:00').getDay()])),
            h('span', { className: 'htx-dateNavCnt' }, d.hasSnapshot ? '快照' : d.isLatest ? '最新' : '·'))),
          h('span', { className: 'htx-dateNavHint' }, '最近 10 个交易日；带「快照」为 9:25 定格采集，可复盘竞价量与委比')),

        // 右侧内容
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { className: 'htx-toolbar' },
            h('div', { className: 'htx-row', style: { marginBottom: 0 } },
              h('h3', { className: 'htx-cardTitle', style: { margin: 0 } }, `盘前竞价 · ${v.date || '加载中'}`),
              h('span', { className: 'htx-badge' + (isLive ? ' htx-badgeUp' : ' htx-badgeFlat') }, v.phaseLabel || (isLive ? '竞价中' : '已定格'))),
            h('span', { className: 'htx-meta' },
              `全市场 ${st.total ?? 0} 只 · 高开 ${st.up ?? 0} / 低开 ${st.down ?? 0}`,
              v.updatedAt || data.updatedAt ? ` · ${new Date(v.updatedAt || data.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
              data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, ' · 刷新失败') : null),
            h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload(), label: '立即刷新盘前竞价' })),

          data.value == null
            ? (data.error ? h(ErrorBox, { error: data.error }) : h(Spinner))
            : h('div', null,
              // 状态条
              h('div', { className: 'htx-aucPhase' + (isLive ? ' live' : '') },
                h('span', null, h('span', { className: 'htx-aucDot' }), v.phaseLabel || '盘前竞价'),
                h('span', { className: 'htx-aucClock' }, v.clock || ''),
                isLive && v.countdown != null
                  ? h('span', null, `距 9:25 定格 ${Math.floor(v.countdown / 60)} 分 ${String(v.countdown % 60).padStart(2, '0')} 秒`)
                  : null,
                v.capturedAt ? h('span', { className: 'htx-aucNote' }, `快照采集于 ${new Date(v.capturedAt).toLocaleString('zh-CN', { hour12: false })}`) : null,
                v.partial ? h('span', { className: 'htx-metaWarn' }, '本轮数据部分覆盖') : null),

              // 指标卡
              h('div', { className: 'htx-metrics' },
                metric('高开家数', String(st.up ?? 0), 'htx-up'),
                metric('低开家数', String(st.down ?? 0), 'htx-down'),
                metric('竞价涨停', String(st.limitUp ?? 0), 'htx-up'),
                metric('竞价跌停', String(st.limitDown ?? 0), 'htx-down'),
                metric('大幅高开 ≥3%', String(st.high3 ?? 0), 'htx-up'),
                metric('大幅低开 ≤-3%', String(st.low3 ?? 0), 'htx-down'),
                metric('平均竞价涨幅', aucPct(st.avgPct), cls(st.avgPct)),
                metric('竞价量(万手)', st.volumeShou == null ? '-' : (st.volumeShou / 1e4).toLocaleString('zh-CN', { maximumFractionDigits: 1 })),
                metric('竞价额(亿)', st.amountYi == null ? '-' : String(st.amountYi))),

              // 指数竞价 + 昨日对比
              indices.length ? h('div', { className: 'htx-idxGrid' },
                indices.map((x) => h('div', { key: x.code, className: 'htx-idxCard' },
                  h('div', { className: 'htx-idxName' }, x.name),
                  h('div', { className: 'htx-idxVal' },
                    h('span', { className: 'htx-idxOpen' }, fmt(x.open)),
                    h('span', { className: 'htx-idxPct ' + cls(x.openPct) }, aucPct(x.openPct)))))) : null,

              compare ? h('div', { className: 'htx-cmpChips' },
                h('span', { className: 'htx-cmpChip' }, compare.hasStockSnapshot
                  ? `较 ${compare.date || '上一交易日'}：高开 ${compare.deltaUp == null ? '-' : (compare.deltaUp > 0 ? '+' : '') + compare.deltaUp} 只 · 竞价涨停 ${compare.deltaLimitUp == null ? '-' : (compare.deltaLimitUp > 0 ? '+' : '') + compare.deltaLimitUp} 只 · 平均涨幅 ${aucPct(compare.deltaAvgPct)}`
                  : `较 ${compare.date || '上一交易日'}：暂无个股快照可对比`)) : null,

              // 涨跌家数分档
              dist.length ? h('div', { className: 'htx-card' },
                h('h3', { className: 'htx-cardTitle' }, '竞价涨跌家数分布', h('span', { className: 'htx-meta' }, ` · 共 ${st.valid ?? 0} 只有效竞价，按 11 档半开区间统计，互不重叠`)),
                h('div', { className: 'htx-distGrid' },
                  dist.map((d) => h('div', { key: d.label, className: 'htx-distCol', title: `${d.label}：${d.count} 只` },
                    h('span', { className: 'htx-distCnt' }, String(d.count)),
                    h('div', { className: 'htx-distBar ' + bandCls(d.label), style: { height: `${Math.max(2, (d.count / maxCnt) * 52)}px` } }),
                    h('span', { className: 'htx-distLbl' }, d.label))))) : null,

              // 自选股竞价提示
              watchlist.length ? h('div', { className: 'htx-card' },
                h('h3', { className: 'htx-cardTitle' }, '自选股竞价提示', h('span', { className: 'htx-meta' }, ` · ${watchlist.length} 只，按异动幅度排序`)),
                h('div', { className: 'htx-watchHint' },
                  watchlist.slice(0, 20).map((r) => h('span', {
                    key: r.code, className: 'htx-watchTag',
                    title: `${r.name}(${r.code}) 竞价格 ${fmt(r.open)} / 昨收 ${fmt(r.prevClose)}`,
                  },
                    h('b', null, r.name),
                    h('span', { className: cls(r.openPct) }, `${r.tag} ${aucPct(r.openPct)}`))))) : null,

              // 异动分区 + 主表
              h('div', { className: 'htx-card', style: { paddingTop: 10 } },
                h('div', { className: 'htx-catChips', role: 'group', 'aria-label': '竞价异动分区' },
                  VIEWS.map((o) => h('button', {
                    key: o.value, type: 'button', className: 'htx-catChip', 'aria-pressed': view === o.value,
                    onClick: () => { setView(o.value); setSort({ key: null, dir: null }); },
                    title: `${o.label}（点击查看）`,
                  }, o.label))),
                !displayRows.length ? h(Empty, { text: emptyNote })
                  : h('div', { style: { overflowX: 'auto' } },
                    h(DataTable, { columns, rows: displayRows.slice(0, 300), getKey: (r) => r.code, sort, onSortChange })),
                displayRows.length > 300 ? h('p', { className: 'htx-chartNote' }, `共 ${displayRows.length} 只，表格仅显示异动幅度最大的前 300 只。`) : null),

              h('p', { className: 'htx-chartNote' },
                v.note || '盘前竞价数据仅供研究参考，不构成投资建议。',
                v.scanNote ? ` ${v.scanNote}` : '',
                hasVolume ? '' : ' 当前为开盘价重建快照，竞价量/委比/未匹配量无法回溯，列显示「—」。',
                ' 数据源：腾讯 qt.gtimg.cn（竞价实时/定格）、新浪 Market_Center（全市场代码表与开盘价重建）、腾讯指数日K（历史指数竞价）。',
                ' 竞价时段价格可撤单，最终以 09:25 定格为准。'))));
    }

    // ---------- 模拟仓 ----------
    const PORTFOLIO_CODE_RE = /^(?:(?:sh|sz|bj)[.\-_]?)?(\d{6})(?:\.(?:sh|sz|ss|bj))?$/i;
    const extractPortfolioCode = (s) => {
      const m = String(s || '').trim().match(PORTFOLIO_CODE_RE);
      return m ? m[1] : '';
    };
    const normPortfolioName = (s) => String(s ?? '').replace(/[\s\u3000]+/g, '').replace(/[-－]/g, '').toUpperCase();

    function PortfolioView() {
      const [form, setForm] = useState({ symbol: '', shares: '', price: '' });
      const [busy, setBusy] = useState(null);   // null | 'buy' | 'sell' | 'reset'
      const [sort, setSort] = useState({ key: null, dir: null });
      const [showTrades, setShowTrades] = useState(false);
      const [showDaily, setShowDaily] = useState(false);
      const [dailyMonth, setDailyMonth] = useState(null); // 每日盈亏月度筛选（null=全部 | 'YYYY-MM'）
      const [showCleared, setShowCleared] = useState(false); // 已了结持仓（清仓周期）默认隐藏，与流水/每日盈亏同排切换
      const [intent, setIntent] = useState(null); // { side:'buy'|'sell'|'cost', symbol, name } 行内按钮预填的意图
      const [costVal, setCostVal] = useState('');
      const [sentVal, setSentVal] = useState('');
      const [quoteLoading, setQuoteLoading] = useState(false);
      const [quoteTick, setQuoteTick] = useState(0); // 行内「加仓/卖出」再次点同一股票时触发刷新实时价
      const [resolvedStock, setResolvedStock] = useState(null); // { code, name }
      const [sug, setSug] = useState([]);
      const [sugIdx, setSugIdx] = useState(0);
      const [sugLoading, setSugLoading] = useState(false);
      const priceEditedRef = useRef(false); // 用户是否手动改过成交价（手动改过则不被自动行情覆盖）
      const quoteSeqRef = useRef(0);
      const sugSeqRef = useRef(0);
      const sugTimerRef = useRef(0);
      const sugQueryRef = useRef('');
      const sugRef = useRef([]);
      const skipSugRef = useRef(false);
      const symbolValRef = useRef('');
      const symbolInputRef = useRef(null);
      const sharesInputRef = useRef(null);
      const itemsRef = useRef([]);
      symbolValRef.current = form.symbol;
      const trades = useData(() => (showTrades ? api('portfolio.trades') : Promise.resolve(null)), [showTrades]);
      const daily = useData(() => (showDaily ? api('portfolio.daypnl', { count: 500 }) : Promise.resolve(null)), [showDaily]);
      const data = useData(() => api('portfolio.list'), [], { refreshMs: 15000 });
      itemsRef.current = data.value?.items || [];
      // 盘中盈亏趋势：15s 静默轮询（采样端每分钟落点，图随刷新前移）
      const intraday = useData(() => api('portfolio.intraday'), [], { refreshMs: 15000 });
      const applySug = (next, query = '') => {
        sugRef.current = next;
        sugQueryRef.current = query;
        setSug(next);
        setSugIdx(0);
      };
      const findUnambiguous = (q, hits, preferHeld = false) => {
        const normQ = normPortfolioName(q);
        if (!normQ) return null;
        const heldExact = itemsRef.current.find((it) => it.name && normPortfolioName(it.name) === normQ);
        if (heldExact) return { code: heldExact.symbol, name: heldExact.name };
        const list = Array.isArray(hits) ? hits : [];
        const exact = list.find((h) => h.name && normPortfolioName(h.name) === normQ);
        if (exact) return { code: exact.code, name: exact.name };
        if (list.length === 1) return { code: list[0].code, name: list[0].name };
        if (preferHeld) {
          const heldHits = list.filter((h) => (itemsRef.current.find((it) => it.symbol === h.code)?.shares || 0) > 0);
          if (heldHits.length === 1) return { code: heldHits[0].code, name: heldHits[0].name };
        }
        return null;
      };
      const symbolCode = extractPortfolioCode(form.symbol);
      const isCostIntent = intent?.side === 'cost';
      const set = (k) => (e) => {
        const val = e.target.value;
        if (k === 'symbol') {
          if (intent) { setIntent(null); setCostVal(''); }
          skipSugRef.current = false;
          priceEditedRef.current = false;
          setResolvedStock(null);
          const nextCode = extractPortfolioCode(val);
          if (nextCode && nextCode === symbolCode) setQuoteTick((n) => n + 1);
          setForm((f) => ({ ...f, symbol: val, price: '' }));
          return;
        }
        if (k === 'price') priceEditedRef.current = true;
        setForm((f) => ({ ...f, [k]: val }));
      };
      const pickSug = (item, { focusShares = true } = {}) => {
        if (!item?.code) return;
        ++sugSeqRef.current;
        window.clearTimeout(sugTimerRef.current);
        skipSugRef.current = symbolValRef.current !== item.code;
        applySug([], '');
        setSugLoading(false);
        if (intent) { setIntent(null); setCostVal(''); }
        priceEditedRef.current = false;
        setResolvedStock({ code: item.code, name: item.name || item.code });
        if (item.code === symbolCode) setQuoteTick((n) => n + 1);
        setForm((f) => ({ ...f, symbol: item.code, price: '' }));
        if (focusShares && !String(form.shares || '').trim()) {
          window.setTimeout(() => sharesInputRef.current?.focus(), 0);
        }
      };
      // 整手（100 股）加减：空值按 +100 起步；减仓时步进不低于最小有效股数
      const stepShares = (delta) => setForm((f) => {
        const cur = Math.max(0, Math.floor(Number(f.shares)) || 0);
        const next = delta > 0 ? cur + delta : Math.max(cur > 100 ? cur + delta : 100, 1);
        return { ...f, shares: String(next) };
      });
      // 成交价步进：A股按 0.01 元（场内基金/ETF 按 0.001 元），按住 Shift 为 10 倍步长；调整后视为手动改价，不被自动行情覆盖
      const priceTickOf = (code, valStr) => {
        const isFund = /^(15|16|50|51|56|58)\d{4}$/.test(code || '');
        const has3Dec = /\.\d{3,}$/.test(String(valStr || '').trim());
        return (isFund || has3Dec) ? { tick: 0.001, dec: 3, scale: 1000 } : { tick: 0.01, dec: 2, scale: 100 };
      };
      const stepPrice = (dir, mult = 1) => {
        priceEditedRef.current = true;
        setForm((f) => {
          const cur = Number(f.price);
          if (!Number.isFinite(cur) || cur <= 0) return f;
          const { dec, scale } = priceTickOf(extractPortfolioCode(f.symbol), f.price);
          const nextInt = Math.max(1, Math.round(cur * scale) + dir * mult);
          return { ...f, price: (nextInt / scale).toFixed(dec) };
        });
      };
      // 名称/拼音防抖联想搜索：不依赖 busy，避免多候选提示后被清掉下拉
      useEffect(() => {
        window.clearTimeout(sugTimerRef.current);
        if (skipSugRef.current) {
          skipSugRef.current = false;
          return undefined;
        }
        const q = form.symbol.trim();
        if (isCostIntent || !q || extractPortfolioCode(q)) {
          ++sugSeqRef.current;
          applySug([], '');
          setSugLoading(false);
          return undefined;
        }
        if (sugQueryRef.current === q) return undefined;
        const seq = ++sugSeqRef.current;
        setSugLoading(true);
        sugTimerRef.current = window.setTimeout(() => {
          api('suggest', { q, count: 8 }).then((v) => {
            if (sugSeqRef.current !== seq) return;
            applySug(v.items || [], q);
          }).catch(() => {
            if (sugSeqRef.current !== seq) return;
            applySug([], '');
          }).finally(() => {
            if (sugSeqRef.current === seq) setSugLoading(false);
          });
        }, 220);
        return () => window.clearTimeout(sugTimerRef.current);
      }, [form.symbol, isCostIntent]);
      // 代码满 6 位时默认自动填充当前实时价格（先秒填持仓表缓存现价，再拉取最新实时行情刷新；若用户已手改则不覆盖）
      useEffect(() => {
        const seq = ++quoteSeqRef.current;
        if (isCostIntent || !symbolCode) {
          setQuoteLoading(false);
          return;
        }
        const held = itemsRef.current.find((it) => it.symbol === symbolCode);
        if (held?.name) {
          setResolvedStock((cur) => (cur?.code === symbolCode && cur.name ? cur : { code: symbolCode, name: held.name }));
        }
        if (held?.price != null && !priceEditedRef.current) {
          setForm((f) => (extractPortfolioCode(f.symbol) === symbolCode && !priceEditedRef.current ? { ...f, price: String(held.price) } : f));
        }
        setQuoteLoading(true);
        api('quote', { symbols: [symbolCode] }).then((res) => {
          if (quoteSeqRef.current !== seq) return;
          const q0 = res?.quotes?.[0];
          if (q0?.name) {
            setResolvedStock((cur) => (cur?.code === symbolCode && cur.name === q0.name ? cur : { code: symbolCode, name: q0.name }));
          }
          const p = q0?.price;
          if (p != null && p > 0 && !priceEditedRef.current) {
            setForm((f) => (extractPortfolioCode(f.symbol) === symbolCode && !priceEditedRef.current ? { ...f, price: String(p) } : f));
          }
        }).catch(() => { /* 拉取失败不阻断下单，留空提交仍按实时现价成交 */ }).finally(() => {
          if (quoteSeqRef.current === seq) setQuoteLoading(false);
        });
      }, [symbolCode, quoteTick, isCostIntent]);
      const onSymbolFocus = () => {
        const q = form.symbol.trim();
        if (isCostIntent || !q || extractPortfolioCode(q) || sugRef.current.length > 0) return;
        const seq = ++sugSeqRef.current;
        setSugLoading(true);
        api('suggest', { q, count: 8 }).then((v) => {
          if (sugSeqRef.current !== seq || symbolValRef.current.trim() !== q) return;
          applySug(v.items || [], q);
        }).catch(() => {}).finally(() => {
          if (sugSeqRef.current === seq) setSugLoading(false);
        });
      };
      const onSymbolBlur = () => {
        const q = form.symbol.trim();
        if (isCostIntent || !q || extractPortfolioCode(q)) {
          applySug([], '');
          return;
        }
        if (sugQueryRef.current === q) {
          const match = findUnambiguous(q, sugRef.current, false);
          if (match) pickSug(match, { focusShares: false });
          else applySug([], '');
          return;
        }
        const localMatch = findUnambiguous(q, [], false);
        if (localMatch) {
          pickSug(localMatch, { focusShares: false });
          return;
        }
        window.clearTimeout(sugTimerRef.current);
        const seq = ++sugSeqRef.current;
        applySug([], '');
        setSugLoading(true);
        api('suggest', { q, count: 6 }).then((v) => {
          if (sugSeqRef.current !== seq || symbolValRef.current.trim() !== q) return;
          const hits = v.items || [];
          const match = findUnambiguous(q, hits, false);
          if (match) pickSug(match, { focusShares: false });
        }).catch(() => {}).finally(() => {
          if (sugSeqRef.current === seq) setSugLoading(false);
        });
      };
      const trade = async (side) => {
        const raw = form.symbol.trim();
        if (!raw) { notifyError('请输入 6 位股票代码或股票名称'); return; }
        let code = extractPortfolioCode(raw);
        let resolvedName = resolvedStock?.code === code ? resolvedStock.name : null;
        const shares = Math.floor(Number(form.shares));
        if (!shares || shares <= 0) { notifyError('请输入有效股数'); return; }
        const price = form.price.trim() === '' ? undefined : Number(form.price);
        if (price != null && (!price || price <= 0)) { notifyError('成交价需为正数（留空按实时现价成交）'); return; }
        setBusy(side);
        try {
          if (!code) {
            window.clearTimeout(sugTimerRef.current);
            const seq = ++sugSeqRef.current;
            let hits = (sugQueryRef.current === raw && sugRef.current.length) ? sugRef.current : null;
            if (!hits) {
              const v = await api('suggest', { q: raw, count: 6 });
              if (sugSeqRef.current !== seq) return;
              hits = v.items || [];
            }
            const match = findUnambiguous(raw, hits, side === 'sell');
            if (!match) {
              if (hits.length > 1) {
                applySug(hits, raw);
                symbolInputRef.current?.focus();
                notifyWarn(`「${raw}」匹配到多只股票，请在下拉列表选择后再${side === 'buy' ? '买入' : '卖出'}`);
                return;
              }
              notifyError(`未找到股票「${raw}」，请确认名称或改用 6 位代码`);
              return;
            }
            code = match.code;
            resolvedName = match.name;
            setSugLoading(false);
            setResolvedStock({ code, name: resolvedName });
            skipSugRef.current = symbolValRef.current !== code;
            applySug([], '');
            setForm((f) => ({ ...f, symbol: code }));
          }
          const r = await api(`portfolio.${side}`, { symbol: code, shares, price });
          ++sugSeqRef.current;
          skipSugRef.current = false;
          setSugLoading(false);
          applySug([], '');
          setResolvedStock(null);
          priceEditedRef.current = false;
          setForm({ symbol: '', shares: '', price: '' });
          setIntent(null);
          data.reload();
          if (showTrades) trades.reload();
          notifyOk(`${side === 'buy' ? '买入' : '卖出'}成交：${r.name || resolvedName || code}(${r.symbol || code}) ${r.price}×${shares}，可用现金 ${fmt(r.cash)}${r.negativeCash ? '（现金已转负，模拟盘不限制）' : ''}`);
        } catch (e) { notifyError(e.message); } finally { setBusy(null); }
      };
      const resetSim = async () => {
        if (!window.confirm('确定重置模拟仓？将清空全部持仓与成交流水，现金回到初始资金。')) return;
        setBusy('reset');
        try { await api('portfolio.reset', {}); data.reload(); trades.reload(); notifyOk('模拟仓已重置'); }
        catch (e) { notifyError(e.message); } finally { setBusy(null); }
      };
      const adjustCost = async () => {
        const rawTarget = (intent?.symbol || extractPortfolioCode(form.symbol) || form.symbol || '').trim();
        if (!rawTarget) { notifyError('请输入 6 位股票代码或股票名称'); return; }
        const costPrice = Number(costVal);
        if (!costPrice || costPrice <= 0) { notifyError('请输入有效的新成本价（正数）'); return; }
        setBusy('cost');
        try {
          const r = await api('portfolio.setCost', { symbol: rawTarget, costPrice });
          setIntent(null); setCostVal('');
          data.reload();
          notifyOk(`成本价已调整：${r.name || r.symbol} ${r.prevCostPrice} → ${r.costPrice}，累计盈亏已按新成本重算`);
        } catch (e) { notifyError(e.message); } finally { setBusy(null); }
      };
      const recordDaily = async () => {
        const already = daily.value?.items?.some((r) => r.date === daily.value.today);
        if (already && !window.confirm('今日已有记录，重新记录将覆盖（按当前实时数据计算）。继续？')) return;
        setBusy('dayrec');
        try {
          const r = await api('portfolio.daypnlRecord', {});
          daily.reload();
          notifyOk(`每日盈亏已记录：${r.date} 当日盈亏 ${r.totalDayPnl >= 0 ? '+' : ''}${fmt(r.totalDayPnl)}${r.totalOpDayPnl != null ? `（操作增量 ${r.totalOpDayPnl > 0 ? '+' : ''}${fmt(r.totalOpDayPnl)}）` : ''}${r.overwritten ? '（已覆盖原记录）' : ''}`);
        } catch (e) { notifyError(e.message); } finally { setBusy(null); }
      };
      const runSentence = async () => {
        const text = sentVal.trim();
        if (!text) { notifyError('请输入一句话指令，如：买入胜宏科技500股价格145.11'); return; }
        setBusy('sentence');
        try {
          const r = await api('portfolio.sentence', { text });
          setSentVal('');
          data.reload(); if (showTrades) trades.reload();
          if (r.needConfirm) {
            notifyWarn(`${r.note} 候选：${r.candidates.slice(0, 4).map((c) => `${c.code} ${c.name}`).join('、')}`);
            return;
          }
          const si = r.sentence?.interpreted || {};
          const sideCn = si.side === 'buy' ? '买入' : '卖出';
          notifyOk(`${sideCn}成交：${r.name || si.symbol} ${r.price}×${r.shares}，可用现金 ${fmt(r.cash)}${r.negativeCash ? '（现金已转负，模拟盘不限制）' : ''}`);
        } catch (e) { notifyError(e.message); } finally { setBusy(null); }
      };
      const tv = data.value?.totalValue; // 占比列用（声明提前，避免列回调引用 TDZ）
      const columns = [
        { label: '代码', render: (r) => h('span', { style: { fontWeight: 600 } }, r.symbol) },
        { label: '名称', key: 'name' },
        { label: '持股（最新/昨日）', key: 'shares', headerTitle: '最新持股 / 昨日持股（日初持股 = 当前股数 + 今日卖出 − 今日买入）', align: 'right', render: (r) => ((r.shares || 0) > 0 ? `${r.shares}/${r.prevShares ?? r.shares}` : h('span', { style: { opacity: .6 }, title: `已清仓（${r.closedAt ? r.closedAt.slice(0, 10) : ''}），昨日持股 ${r.prevShares ?? '-'}，下一交易日起不再显示` }, `0/${r.prevShares ?? 0}`)) },
        { label: '成本价', key: 'costPrice', align: 'right' },
        { label: '现价', key: 'price', align: 'right' },
        { label: '最新涨跌幅', headerTitle: '当日涨跌幅（现价 vs 昨收）', render: (r) => (r.pctChange == null ? '-' : `${r.pctChange >= 0 ? '+' : ''}${r.pctChange}%`), className: (r) => (r.pctChange == null ? '' : r.pctChange >= 0 ? 'htx-up' : 'htx-down'), align: 'right', sortable: true, sortValue: (r) => (r.pctChange ?? null) },
        { label: '当日盈亏', headerTitle: '按成交订单分段计算：昨日持仓×(现价−昨收) + 今日买入×(现价−买入价) + 今日卖出×(卖价−昨收)', render: (r) => (r.dayPnl == null ? '-' : `${r.dayPnl >= 0 ? '+' : ''}${fmt(r.dayPnl)}`), className: (r) => (r.dayPnl == null ? '' : r.dayPnl >= 0 ? 'htx-up' : 'htx-down'), align: 'right', sortable: true, sortValue: (r) => (r.dayPnl ?? null),
          cellTitle: (r) => (r.dayBought || r.daySold ? `今日成交：买 ${r.dayBought || 0} 股${r.dayAvgBuy != null ? ` @ ${r.dayAvgBuy}` : ''}，卖 ${r.daySold || 0} 股${r.dayAvgSell != null ? ` @ ${r.dayAvgSell}` : ''}；当日盈亏已按成交价分段计算` : null) },
        { label: '操作增量', headerTitle: '今日操作带来的盈亏增量 = 实际当日盈亏 − 昨日持仓基准盈亏（不操作当日盈亏）\n＝ 今日买入×(现价−买入均价) + 今日卖出×(卖出均价−现价)\n正数 = 操作优于不操作，负数 = 操作劣于不操作；今日无操作显示 -',
          render: (r) => (!(r.dayBought || r.daySold) || r.opDayPnl == null ? '-' : `${r.opDayPnl > 0 ? '+' : ''}${fmt(r.opDayPnl)}`),
          className: (r) => (!(r.dayBought || r.daySold) || r.opDayPnl == null || r.opDayPnl === 0 ? '' : r.opDayPnl > 0 ? 'htx-up' : 'htx-down'),
          align: 'right', sortable: true, sortValue: (r) => ((r.dayBought || r.daySold) ? (r.opDayPnl ?? null) : null),
          cellTitle: (r) => (r.dayBought || r.daySold ? `不操作当日盈亏（昨日 ${r.prevShares ?? 0} 股）：${r.baseDayPnl == null ? '-' : `${r.baseDayPnl >= 0 ? '+' : ''}${fmt(r.baseDayPnl)}`}\n实际当日盈亏：${r.dayPnl == null ? '-' : `${r.dayPnl >= 0 ? '+' : ''}${fmt(r.dayPnl)}`}\n操作增量：${r.opDayPnl == null ? '-' : `${r.opDayPnl > 0 ? '+' : ''}${fmt(r.opDayPnl)}`}` : '今日无操作，操作增量为 0') },
        { label: '市值', key: 'marketValue', align: 'right' },
        { label: '持仓成本', headerTitle: '成本金额 = 成本价 × 股数（摊薄口径）', render: (r) => ((r.shares > 0 && r.costPrice != null) ? fmt(+(r.costPrice * r.shares).toFixed(2)) : '-'), align: 'right', sortable: true, sortValue: (r) => ((r.shares > 0 && r.costPrice != null) ? +(r.costPrice * r.shares).toFixed(2) : null) },
        { label: '占比', headerTitle: '市值 ÷ 持仓总市值 ×100%', render: (r) => ((r.shares > 0 && r.marketValue != null && tv > 0) ? `${+((r.marketValue / tv) * 100).toFixed(1)}%` : '-'), align: 'right' },
        { label: '盈亏', headerTitle: '持仓累计盈亏 =（现价 − 成本价）× 股数；已清仓行 = 该持仓周期累计已实现盈亏（累计卖出 − 累计买入）', cellTitle: (r) => (!(r.shares > 0) && r.closedAt ? '已清仓：保留该持仓周期的累计已实现盈亏（累计卖出金额 − 累计买入金额），持股数与市值已置空' : null), render: (r) => `${fmt(r.pnl)} (${fmt(r.pnlPct)}%)`, className: (r) => (r.pnl >= 0 ? 'htx-up' : 'htx-down'), align: 'right' },
        { label: '', render: (r) => h('span', { className: 'htx-rowBtns' },
            h('button', {
              className: 'htx-btn htx-btnSm htx-btnAccent',
              title: `给 ${r.name || r.symbol} 加仓：预填代码与实时现价，输入追加股数后点「买入」（成本按加权平均更新）`,
              onClick: () => {
                ++sugSeqRef.current;
                window.clearTimeout(sugTimerRef.current);
                skipSugRef.current = symbolValRef.current !== r.symbol;
                setSugLoading(false);
                applySug([], '');
                setResolvedStock({ code: r.symbol, name: r.name || r.symbol });
                priceEditedRef.current = false;
                setForm({ symbol: r.symbol, shares: '', price: r.price != null ? String(r.price) : '' });
                setIntent({ side: 'buy', symbol: r.symbol, name: r.name });
                setQuoteTick((n) => n + 1);
              },
            }, '加仓'),
            h('button', {
              className: 'htx-btn htx-btnSm htx-btnDanger',
              disabled: !(r.shares > 0),
              title: (r.shares > 0) ? `卖出 ${r.name || r.symbol}：预填代码、持仓股数与实时现价` : '已清仓，无可卖持仓',
              onClick: () => {
                ++sugSeqRef.current;
                window.clearTimeout(sugTimerRef.current);
                skipSugRef.current = symbolValRef.current !== r.symbol;
                setSugLoading(false);
                applySug([], '');
                setResolvedStock({ code: r.symbol, name: r.name || r.symbol });
                priceEditedRef.current = false;
                setForm({ symbol: r.symbol, shares: String(r.shares), price: r.price != null ? String(r.price) : '' });
                setIntent({ side: 'sell', symbol: r.symbol, name: r.name });
                setQuoteTick((n) => n + 1);
              },
            }, '卖出'),
            h('button', {
              className: 'htx-btn htx-btnSm',
              disabled: !(r.shares > 0),
              title: (r.shares > 0) ? `调整 ${r.name || r.symbol} 的成本价（记账修正：累计盈亏按新成本重算，现金与流水不变）` : '已清仓，无需调整成本',
              onClick: () => {
                ++sugSeqRef.current;
                window.clearTimeout(sugTimerRef.current);
                skipSugRef.current = symbolValRef.current !== r.symbol;
                setSugLoading(false);
                applySug([], '');
                setResolvedStock({ code: r.symbol, name: r.name || r.symbol });
                priceEditedRef.current = false;
                setForm({ symbol: r.symbol, shares: '', price: '' });
                setCostVal(r.costPrice != null ? String(r.costPrice) : '');
                setIntent({ side: 'cost', symbol: r.symbol, name: r.name });
              },
            }, '改成本')) },
      ];
      const items = data.value?.items || [];
      const netPnl = data.value?.netPnl;            // 累计盈亏 = 总资产 − 初始资金
      const realizedPnl = data.value?.realizedPnl;  // 已兑现 = 总资产 − 持仓浮盈 − 初始资金（已实现部分，正数=盈利），派生值
      const openPnl = data.value?.openPnl;          // 持仓浮盈：锚成本口径（实时价 − 成本价）×股数
      const quotesReliable = data.value?.quotesReliable !== false;
      const tdp = data.value?.totalDayPnl;
      const tbdp = data.value?.totalBaseDayPnl;     // 昨日持仓基准当日盈亏（不操作当日盈亏）
      const topd = data.value?.totalOpDayPnl;       // 今日操作带来的盈亏增量 = 当日盈亏 − 不操作当日盈亏
      const dayPnlSettled = data.value?.dayPnlSettled;
      const cashV = data.value?.cash;
      const assets = data.value?.totalAssets;
      const totalValue = data.value?.totalValue;
      // 排序三态：desc → asc → 取消（与自选页一致，null 沉底）
      const onSortChange = (key) => setSort((s) => (
        s.key !== key ? { key, dir: 'desc' } : s.dir === 'desc' ? { key, dir: 'asc' } : { key: null, dir: null }
      ));
      const sortCol = sort.key && sort.dir ? columns.find((c) => c.label === sort.key) : null;
      const displayRows = sortCol && sortCol.sortValue
        ? [...items].sort((a, b) => {
            const va = sortCol.sortValue(a), vb = sortCol.sortValue(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return sort.dir === 'asc' ? va - vb : vb - va;
          })
        : items;
      const tradeBtn = (side, label) => h('button', {
        className: 'htx-btn htx-btnSm ' + (side === 'buy' ? 'htx-btnPrimary' : 'htx-btnDanger'),
        disabled: busy != null, onClick: () => trade(side),
      }, busy === side ? '委托中…' : label);
      // 已了结持仓表列：每个清仓周期一行（累计买入/卖出/盈亏/盈亏% 均由流水重放得出）
      const clearedColumns = [
        { label: '代码', render: (r) => h('span', { style: { fontWeight: 600 } }, r.symbol) },
        { label: '名称', key: 'name' },
        { label: '清仓日期', render: (r) => (r.closedAt ? bjStamp(r.closedAt, 16, 5) : '-') },
        { label: '持有天数', align: 'right', render: (r) => (r.heldDays != null ? `${r.heldDays} 天` : '-') },
        { label: '累计买入', key: 'buySum', align: 'right' },
        { label: '累计卖出', key: 'sellSum', align: 'right' },
        { label: '盈亏', align: 'right', render: (r) => h('span', { className: r.realized >= 0 ? 'htx-up' : 'htx-down', style: { fontWeight: 600 } }, `${r.realized >= 0 ? '+' : ''}${fmt(r.realized)}`) },
        { label: '盈亏%', align: 'right', render: (r) => (r.buySum ? `${r.realized >= 0 ? '+' : ''}${+((r.realized / r.buySum) * 100).toFixed(2)}%` : '-') },
      ];
      return h('div', null,
        h('div', { className: 'htx-toolbar' },
          h(Field, {
            label: h('span', {
              style: { maxWidth: 156, overflow: 'hidden', textOverflow: 'ellipsis', display: 'block', whiteSpace: 'nowrap' },
              title: resolvedStock ? `${resolvedStock.code} ${resolvedStock.name}` : undefined,
            }, resolvedStock?.name
              ? `代码/名称 · ${resolvedStock.name}`
              : (sugLoading ? '代码/名称 · 查询中…' : '代码/名称')),
          },
            h('div', { className: 'htx-sugWrap' },
              h('input', {
                ref: symbolInputRef,
                className: 'htx-input',
                style: { width: 156 },
                placeholder: '代码或名称，如 茅台',
                title: '支持 6 位代码（600519）或股票名称/拼音（贵州茅台 / 茅台 / gzmt），自动查代码并填充实时价',
                value: form.symbol,
                onChange: set('symbol'),
                onFocus: onSymbolFocus,
                onBlur: onSymbolBlur,
                onKeyDown: async (e) => {
                  if (e.isComposing || e.nativeEvent?.isComposing) return;
                  if (sug.length) {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setSugIdx((i) => Math.min(i + 1, sug.length - 1)); return; }
                    if (e.key === 'ArrowUp') { e.preventDefault(); setSugIdx((i) => Math.max(i - 1, 0)); return; }
                    if (e.key === 'Escape') { e.preventDefault(); applySug([], ''); return; }
                    if (e.key === 'Enter') { e.preventDefault(); pickSug(sug[sugIdx] || sug[0]); return; }
                  }
                  if (e.key === 'Enter' && !isCostIntent) {
                    const q = form.symbol.trim();
                    if (!q || extractPortfolioCode(q)) return;
                    e.preventDefault();
                    const localMatch = findUnambiguous(q, [], false);
                    if (localMatch) { pickSug(localMatch); return; }
                    window.clearTimeout(sugTimerRef.current);
                    const seq = ++sugSeqRef.current;
                    setSugLoading(true);
                    try {
                      const v = await api('suggest', { q, count: 8 });
                      if (sugSeqRef.current !== seq || symbolValRef.current.trim() !== q) return;
                      const hits = v.items || [];
                      const match = findUnambiguous(q, hits, false);
                      if (match) { pickSug(match); return; }
                      if (hits.length > 1) {
                        applySug(hits, q);
                        notifyWarn(`「${q}」匹配到多只股票，请在下拉列表选择`);
                        return;
                      }
                      notifyError(`未找到股票「${q}」，请确认名称或改用 6 位代码`);
                    } catch (err) {
                      if (sugSeqRef.current === seq) notifyError(err.message || String(err));
                    } finally {
                      if (sugSeqRef.current === seq) setSugLoading(false);
                    }
                  }
                },
              }),
              sug.length ? h('div', { className: 'htx-sug', role: 'listbox', 'aria-label': '股票联想' },
                sug.map((s, i) => {
                  const held = items.find((x) => x.symbol === s.code && (x.shares || 0) > 0);
                  return h('button', {
                    key: s.code, type: 'button', role: 'option', 'aria-selected': i === sugIdx,
                    className: 'htx-sugItem' + (i === sugIdx ? ' htx-sugOn' : ''),
                    onMouseDown: (e) => e.preventDefault(),
                    onMouseEnter: () => setSugIdx(i),
                    onClick: () => pickSug(s),
                  },
                    h('span', { className: 'htx-sugCode' }, s.code),
                    h('span', { className: 'htx-sugName' }, s.name),
                    held ? h('span', { className: 'htx-sugBadge' }, `持仓 ${held.shares}`) : null,
                    h('span', { className: 'htx-sugMeta' }, s.market.toUpperCase()));
                })) : null)),
          h(Field, { label: '股数' }, h('span', { className: 'htx-stepper' },
            h('button', {
              type: 'button', className: 'htx-stepBtn',
              disabled: busy != null || (Math.floor(Number(form.shares)) || 0) <= 100,
              title: '减少 1 手（−100 股）', 'aria-label': '减少 100 股',
              onClick: () => stepShares(-100),
            }, '−'),
            h('input', {
              ref: sharesInputRef,
              className: 'htx-stepInput', placeholder: '100',
              title: '买卖股数，可点两侧 −/+ 或按方向键 ↑/↓ 按整手（100 股）增减',
              value: form.shares, onChange: set('shares'),
              onKeyDown: (e) => {
                if (e.key === 'ArrowUp') { e.preventDefault(); stepShares(100); }
                else if (e.key === 'ArrowDown') { e.preventDefault(); if ((Math.floor(Number(form.shares)) || 0) > 100) stepShares(-100); }
              },
            }),
            h('button', {
              type: 'button', className: 'htx-stepBtn',
              disabled: busy != null,
              title: '增加 1 手（+100 股）', 'aria-label': '增加 100 股',
              onClick: () => stepShares(100),
            }, '+'))),
          h(Field, { label: '成交价' }, (() => {
            const pNum = Number(form.price);
            const hasPrice = form.price.trim() !== '' && Number.isFinite(pNum) && pNum > 0;
            const { tick } = priceTickOf(symbolCode, form.price);
            return h('span', { className: 'htx-stepper' },
              h('button', {
                type: 'button', className: 'htx-stepBtn',
                disabled: busy != null || !hasPrice || pNum <= tick + 1e-9,
                title: `下调 ${tick} 元（按住 Shift 下调 ${(tick * 10).toFixed(tick < 0.01 ? 2 : 1)} 元）`,
                'aria-label': `减少 ${tick} 元`,
                onClick: (e) => stepPrice(-1, e.shiftKey ? 10 : 1),
              }, '−'),
              h('input', {
                className: 'htx-stepInput', style: { width: 74 },
                placeholder: quoteLoading ? '获取现价…' : '现价',
                title: `默认自动填充当前实时现价，可点两侧 −/+ 或按方向键 ↑/↓ 按 ${tick} 元微调（按住 Shift 10 倍步长）；留空提交仍按实时现价成交`,
                value: form.price, onChange: set('price'),
                onKeyDown: (e) => {
                  if (!hasPrice) return;
                  if (e.key === 'ArrowUp') { e.preventDefault(); stepPrice(1, e.shiftKey ? 10 : 1); }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); if (pNum > tick + 1e-9) stepPrice(-1, e.shiftKey ? 10 : 1); }
                },
              }),
              h('button', {
                type: 'button', className: 'htx-stepBtn',
                disabled: busy != null || !hasPrice,
                title: `上调 ${tick} 元（按住 Shift 上调 ${(tick * 10).toFixed(tick < 0.01 ? 2 : 1)} 元）`,
                'aria-label': `增加 ${tick} 元`,
                onClick: (e) => stepPrice(1, e.shiftKey ? 10 : 1),
              }, '+'));
          })()),
          tradeBtn('buy', '买入'),
          tradeBtn('sell', '卖出'),
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 6 } },
            h('input', {
              className: 'htx-input', style: { width: 300 }, placeholder: '一句话下单：买入胜宏科技500股价格145.11',
              title: '支持：买入/卖出/清仓 + 名称或6位代码 + 股数（500股 / 0.5手）+ 价格（价格145.11 / @145.11 / 145.11元）；清仓自动卖出全部持仓，价格留空按现价成交',
              value: sentVal, onChange: (e) => setSentVal(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter' && busy == null) runSentence(); },
            }),
            h('button', { className: 'htx-btn htx-btnSm htx-btnAccent', disabled: busy != null, onClick: runSentence, title: '解析一句话并执行模拟仓买卖' }, busy === 'sentence' ? '解析中…' : '执行')),
          intent ? h('span', { className: 'htx-intent' },
            `${intent.side === 'buy' ? '加仓' : intent.side === 'sell' ? '减仓' : '调成本'}：${intent.name || intent.symbol}`,
            intent.side === 'cost' ? h('input', {
              className: 'htx-input', style: { width: 90, marginLeft: 6 },
              placeholder: '新成本价', title: '输入新成本价（正数）；调整后累计盈亏 =（现价 − 新成本）× 股数',
              value: costVal, onChange: (e) => setCostVal(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter' && busy == null) adjustCost(); },
            }) : null,
            intent.side === 'cost' ? h('button', {
              className: 'htx-btn htx-btnSm htx-btnPrimary', style: { marginLeft: 6 },
              disabled: busy != null, onClick: adjustCost,
            }, busy === 'cost' ? '调整中…' : '确认调整') : null,
            h('button', { className: 'htx-intentX', title: '取消预填', onClick: () => { setIntent(null); setCostVal(''); } }, '×')) : null,
          h('span', { className: 'htx-meta' },
            `模拟仓 ${items.length} 只`,
            cashV != null ? ` · 可用现金 ${fmt(cashV)}` : '',
            data.updatedAt ? ` · ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
            data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, ' · 刷新失败') : null),
          h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload() })),
        h('div', { className: 'htx-row', style: { marginTop: -6, marginBottom: 10 } },
          h('button', { className: 'htx-btn htx-btnSm', 'aria-pressed': showTrades, onClick: () => setShowTrades((v) => !v) }, showTrades ? '隐藏流水' : '成交流水'),
          h('button', { className: 'htx-btn htx-btnSm', 'aria-pressed': showDaily, onClick: () => setShowDaily((v) => !v) }, showDaily ? '隐藏每日盈亏' : '每日盈亏'),
          (data.value?.clearedHistory?.length || 0) > 0
            ? h('button', {
                className: 'htx-btn htx-btnSm', 'aria-pressed': showCleared,
                title: '按成交流水重放出的已清仓持仓周期：累计买入/卖出/盈亏/持有天数；与「成交流水」「每日盈亏」同源对齐',
                onClick: () => setShowCleared((v) => !v),
              }, showCleared ? '隐藏已了结' : `已了结持仓 ${data.value.clearedHistory.length}`)
            : null,
          h('button', { className: 'htx-btn htx-btnSm htx-btnDanger', disabled: busy != null, onClick: resetSim }, busy === 'reset' ? '重置中…' : '重置模拟仓'),
          h('span', { className: 'htx-meta' }, '模拟盘仅本地记账：买卖按实时现价成交（可指定价格），不接券商、不构成投资建议')),
        items.length && !quotesReliable ? h('p', { className: 'htx-meta', style: { color: 'var(--htx-warn, #d89614)', marginBottom: 8 } }, '⚠ 行情数据不可用或持仓缺价：市值/总资产/盈亏指标暂不可用（不以 0 估值），请稍后刷新重试') : null,
        items.length ? h('div', { className: 'htx-metrics' },
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel', title: quotesReliable ? '总资产 = 可用现金 + 持仓市值' : '行情不可用：无法计算总资产' }, '总资产'), h('p', { className: 'htx-metricValue' }, assets == null ? '—' : fmt(assets))),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel', title: quotesReliable ? '持仓市值 = Σ(现价 × 股数)，行情驱动；与可用现金相加 = 总资产' : '行情不可用：无法计算持仓市值' }, '持仓市值'), h('p', { className: 'htx-metricValue' }, totalValue == null ? '—' : fmt(totalValue))),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel', title: '模拟盘买入不校验现金，可为负数（负债状态）' }, '可用现金'), h('p', { className: 'htx-metricValue ' + (cashV < 0 ? 'htx-down' : '') }, cashV == null ? '-' : `${cashV < 0 ? '−' : ''}${fmt(Math.abs(cashV))}`)),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel', title: '逐持仓口径：各持仓行当日盈亏之和\n＝ 昨日持仓×(现价−昨收) + 今日买入×(现价−买入价) + 今日卖出×(卖价−昨收) + 今日卖今买×(卖价−买入价)\n只由股数、当日成交与昨收/现价决定，与现金修正无关；清仓后其盈亏仍在当日清仓行内计入' }, '当日盈亏', h('span', { style: { fontWeight: 400, opacity: .65, marginLeft: 4 } }, '（逐持仓）')), h('p', { className: 'htx-metricValue ' + (tdp >= 0 ? 'htx-up' : tdp != null ? 'htx-down' : '') }, tdp == null ? '—' : `${tdp >= 0 ? '+' : ''}${fmt(tdp)}`), dayPnlSettled != null && dayPnlSettled !== 0 && h('p', { className: 'htx-metricLabel', style: { marginTop: 2, fontWeight: 400 } }, `已了结 ${dayPnlSettled >= 0 ? '+' : ''}${fmt(dayPnlSettled)}`)),
          h('div', { className: 'htx-metric' },
            h('p', { className: 'htx-metricLabel', title: '以昨日持仓为基准，衡量今日买卖操作带来的当日盈亏增量\n＝ 实际当日盈亏 − 昨仓基准盈亏（不操作当日盈亏）\n＝ Σ[今日买入×(现价−买入均价) + 今日卖出×(卖出均价−现价)]\n正数 = 今日操作比不操作多赚（或少亏）；负数 = 比不操作少赚（或多亏）' }, '操作盈亏增量'),
            h('p', { className: 'htx-metricValue ' + (topd != null && topd > 0 ? 'htx-up' : topd != null && topd < 0 ? 'htx-down' : '') }, topd == null ? '—' : `${topd > 0 ? '+' : ''}${fmt(topd)}`),
            tbdp != null && h('p', { className: 'htx-metricLabel', style: { marginTop: 2, fontWeight: 400 }, title: '若今日不做任何买卖，仅持有昨日持仓时的当日盈亏 = Σ(现价 − 昨收) × 昨日持股' }, `不操作 ${tbdp >= 0 ? '+' : ''}${fmt(tbdp)}`)),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel', title: '累计盈亏 = 总资产 − 初始资金（唯一恒等口径）\n总资产 = 可用现金 + 持仓市值；现金可直接修正，持仓市值按行情计算' }, '累计盈亏'), h('p', { className: 'htx-metricValue ' + (netPnl != null && netPnl >= 0 ? 'htx-up' : netPnl != null ? 'htx-down' : '') }, netPnl == null ? '—' : `${netPnl >= 0 ? '+' : ''}${fmt(netPnl)}`), null),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel', title: '持仓浮盈 = Σ(实时价 − 持仓成本价) × 股数，实时行情驱动\n仅统计当前在持股票；成本价为摊薄成本，可用 setCost 手动调整' }, '持仓浮盈'), h('p', { className: 'htx-metricValue ' + (openPnl != null && openPnl >= 0 ? 'htx-up' : openPnl != null ? 'htx-down' : '') }, openPnl == null ? '—' : `${openPnl >= 0 ? '+' : ''}${fmt(openPnl)}`)),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel', title: '已兑现 = 总资产 − 持仓浮盈 − 初始资金（已实现部分，派生值，随资产自动变化，不能直接修正）\n持仓浮盈为负数时取其相反数计入（即 总资产 + 持仓浮盈的相反数 − 初始资金）\n正数 = 盈利，负数 = 亏损\n如需修正，请直接修正「可用现金」（setCash）或「初始资金」（setInitial）\n清仓记录见下方「已了结持仓」' }, '已兑现'), h('p', { className: 'htx-metricValue ' + (realizedPnl != null && realizedPnl >= 0 ? 'htx-up' : realizedPnl != null ? 'htx-down' : '') }, realizedPnl == null ? '-' : `${realizedPnl >= 0 ? '+' : ''}${fmt(realizedPnl)}`), null),
          h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '持仓数'), h('p', { className: 'htx-metricValue' }, String(items.filter((r) => (r.shares || 0) > 0).length)))) : null,
        // 数据优先：已有数据就一直显示表格，静默刷新只换数据
        data.value == null
          ? (data.error ? h(ErrorBox, { error: data.error }) : h(Spinner))
          : !items.length ? h(Empty, { text: '模拟仓为空', hint: '在上方输入代码或股票名称与股数，点击「买入」即可建仓（成交价留空按实时现价）' })
          : h(DataTable, { columns, rows: displayRows, getKey: (r) => r.symbol, sort, onSortChange }),
        // 已了结持仓（清仓记录）：从成交流水重放的完整持仓周期。默认隐藏，点上方「已了结持仓」按钮展开
        showCleared && Array.isArray(data.value?.clearedHistory) && data.value.clearedHistory.length
          ? h('div', { style: { marginTop: 14 } },
              h('div', { className: 'htx-row', style: { marginBottom: 6 } },
                h('p', { className: 'htx-metricLabel', style: { marginBottom: 0 } }, `已了结持仓（${data.value.clearedHistory.length} 个持仓周期，最近在前）`),
                h('span', { className: 'htx-meta' }, '＝ 成交流水重放：累计买入 − 累计卖出 即该周期已实现盈亏，与「成交流水」「每日盈亏」同源')),
              h(DataTable, { columns: clearedColumns, rows: data.value.clearedHistory, getKey: (r) => `${r.symbol}@${r.closedAt}` }))
          : null,
        // 当日盘中盈亏趋势图：9:25 起每分钟自动采样；≥2 个点才出图
        (() => {
          const iv = intraday.value;
          const pts = iv?.items || [];
          if (intraday.loading && !iv) return null;
          if (pts.length < 2) return h('p', { className: 'htx-meta', style: { marginTop: 12 } },
            iv?.today === iv?.date
              ? '当日盈亏趋势图将在盘中自动生成：交易日 9:25–15:00 每分钟记录一个采样点（当前采样不足，开盘后稍候）。'
              : `今日（${iv?.today}）非交易日或暂无采样；最近采样日 ${iv?.date || '-'}（${pts.length} 个点）。`);
          const lastP = pts[pts.length - 1];
          const inSession = iv.date === iv.today && (lastP?.minutes ?? 0) < 900;
          return h('div', { style: { marginTop: 12 } },
            h('div', { className: 'htx-row', style: { marginBottom: 6 } },
              h('p', { className: 'htx-metricLabel', style: { marginBottom: 0 } }, `当日盈亏趋势（${iv.date}${inSession ? ' · 盘中实时' : ' · 已收盘'}）`),
              iv.water != null && (() => {
                const dim = iv.waterReliable === false; // 早段/样本少/无波动 → 徽章置灰降权
                const wc = dim ? 'var(--dsw-alias-label-tertiary)' : iv.water >= 60 ? '#e63946' : iv.water <= 30 ? '#2a9d8f' : '#2f6fed';
                // 指数对照：按固定顺序展示 沪深300 / 科创50 / 创业板指 同口径水位（截至最后采样时刻）；旧版仅有 indexWater（沪深300）
                const rawIdx = iv.indexWaters || (iv.indexWater != null ? { hs300: { name: '沪深300', water: iv.indexWater } } : {});
                const idxRows = [
                  ...INDEX_WATER_ORDER.filter((k) => rawIdx[k]).map((k) => [k, rawIdx[k]]),
                  ...Object.entries(rawIdx).filter(([k]) => !INDEX_WATER_ORDER.includes(k)),
                ];
                const relOf = (w) => (iv.water != null && w != null ? iv.water - w : null); // 账户水位 − 指数水位（正=跑赢）
                const relTag = (rel) => {
                  if (rel == null) return null;
                  if (rel === 0) return h('span', { style: { fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-tertiary)' } }, ' 持平');
                  return h('span', { style: { fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: rel > 0 ? '#e63946' : '#2a9d8f' } }, ` ${rel > 0 ? '强于 +' : '弱于 '}${rel}`);
                };
                return h('span', { className: 'htx-meta', title: '水位 =（当前值 − 日内最低）÷（日内最高 − 日内最低），0~100% 表示当前值在一天中的相对位置。沪深300 / 科创50 / 创业板指 为同口径指数水位（截至同一时刻），差值 = 账户水位 − 指数水位，正表示账户强于该指数。', style: { display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, opacity: dim ? 0.45 : 1 } },
                  '水位',
                  h('span', { style: { position: 'relative', width: 72, height: 8, borderRadius: 4, background: 'var(--dsw-alias-bg-inset, rgba(127,127,127,.15))', overflow: 'hidden', display: 'inline-block' } },
                    h('span', { style: { position: 'absolute', left: 0, top: 0, bottom: 0, width: `${Math.min(100, Math.max(0, iv.water))}%`, background: wc, opacity: dim ? 0.5 : 0.8, borderRadius: 4, transition: 'width .3s' } })),
                  h('span', { style: { fontVariantNumeric: 'tabular-nums', color: dim ? undefined : wc, fontWeight: 600 } }, `${iv.water}%`),
                  iv.waterReliable === false && h('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, '（早段参考性有限）'),
                  iv.drawdown > 0 && h('span', { style: { fontVariantNumeric: 'tabular-nums' }, title: '距日内最高点的回撤金额' }, ` · 回撤 ${fmt(Math.round(iv.drawdown))}`),
                  idxRows.map(([key, r]) => {
                    const rel = relOf(r.water);
                    return h('span', { key, style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontVariantNumeric: 'tabular-nums', paddingLeft: 4 }, title: `${r.name} 同口径水位（截至同一时刻）：差值 = 账户水位 − ${r.name} 水位，正 = 账户强于${r.name}，负 = 弱于（分离市场因素）` },
                      h('span', { style: { width: 8, height: 8, borderRadius: 4, background: INDEX_WATER_COLORS[key] || '#888', opacity: dim ? 0.5 : 1 } }),
                      `${r.name} ${r.water}%`,
                      relTag(rel));
                  }));
              })(),
              h('span', { className: 'htx-meta' }, `${pts.length} 个采样点 · 9:25 起每分钟自动落盘 · 橙色虚线=当日均值${Object.values(iv.indexWaters || {}).some((r) => Array.isArray(r?.series) && r.series.length >= 2) ? ' · 彩色点线=指数水位' : ''}${pts.some((p) => Array.isArray(p.stocks) && p.stocks.length) ? ' · 彩色实线=持仓个股当日盈亏（点击图例显示/隐藏）' : ''} · 悬停查看分钟数值${intraday.refreshing ? ' · 刷新中…' : ''}`)),
            h(PnlChart, { points: pts, max: iv.max, min: iv.min, indexWaters: iv.indexWaters }),
            h('p', { className: 'htx-meta', style: { marginTop: 4 } },
              `最高 ${iv.max ? `${iv.max.t} ${iv.max.totalDayPnl >= 0 ? '+' : ''}${fmt(iv.max.totalDayPnl)}` : '-'} · 最低 ${iv.min ? `${iv.min.t} ${iv.min.totalDayPnl >= 0 ? '+' : ''}${fmt(iv.min.totalDayPnl)}` : '-'}${iv.range != null ? ` · 日内振幅 ${fmt(iv.range)}` : ''}${iv.close ? ` · 收盘记录 ${iv.close.totalDayPnl >= 0 ? '+' : ''}${fmt(iv.close.totalDayPnl)}` : ''}${intraday.error ? ` · 采样查询失败：${intraday.error}` : ''}`));
        })(),
        showTrades && trades.value ? h('div', { style: { marginTop: 12 } },
          h('p', { className: 'htx-metricLabel', style: { marginBottom: 6 } }, '成交流水（最近在前）'),
          trades.value.items?.length
            ? h('table', { className: 'htx-table' },
                h('thead', null, h('tr', null, [
                  { label: '时间' }, { label: '方向' }, { label: '代码' }, { label: '名称' },
                  { label: '价格', align: 'right' }, { label: '股数', align: 'right' }, { label: '金额', align: 'right' },
                ].map((c) => h('th', { key: c.label, className: c.align === 'right' ? 'htx-num' : undefined }, c.label)))),
                h('tbody', null, trades.value.items.map((t) => h('tr', { key: t.id || t.time },
                  h('td', null, bjStamp(t.time, 16, 5) || '-'),
                  h('td', null, h('span', { className: t.side === 'buy' ? 'htx-up' : 'htx-down', style: { fontWeight: 600 } }, t.side === 'buy' ? '买入' : '卖出')),
                  h('td', null, t.symbol), h('td', null, t.name),
                  h('td', { className: 'htx-num' }, fmt(t.price)),
                  h('td', { className: 'htx-num' }, fmt(t.shares)),
                  h('td', { className: 'htx-num' }, fmt(t.amount))))))
            : h('p', { className: 'htx-meta' }, '暂无成交记录')) : null,
        showDaily ? (() => {
          const dv = daily.value;
          const monthly = dv?.monthly || [];
          const activeMonth = dailyMonth && monthly.some((m) => m.month === dailyMonth) ? dailyMonth : null;
          const dailyRows = dv?.items ? (activeMonth ? dv.items.filter((r) => r.date.startsWith(activeMonth)) : dv.items) : [];
          const fmtSigned = (n, plusZero = true) => (n == null ? '-' : `${n > 0 || (plusZero && n === 0) ? '+' : ''}${fmt(n)}`);
          const pnlCls = (n, zeroPlain = false) => (n == null || (zeroPlain && n === 0) ? '' : n >= 0 ? 'htx-up' : 'htx-down');
          const extremeCell = (val, at, kind) => h('td', {
            className: `htx-num ${pnlCls(val)}`,
            title: val == null ? '该日无盘中采样数据' : `盘中${kind} ${fmtSigned(val)}${at ? `，出现在 ${at}` : ''}`,
          },
            val == null ? '-' : h('div', { style: { lineHeight: 1.35 } }, fmtSigned(val)),
            val != null && at ? h('div', { style: { fontSize: 10.5, lineHeight: 1.25, marginTop: 1, fontWeight: 400, color: 'var(--dsw-alias-label-tertiary)' } }, at) : null);
          return h('div', { style: { marginTop: 12 } },
            h('div', { className: 'htx-row', style: { marginBottom: 6 } },
              h('p', { className: 'htx-metricLabel', style: { marginBottom: 0 } }, '每日盈亏记录（交易日 15:00 后自动记录，最近在前）'),
              h('button', {
                className: 'htx-btn htx-btnSm htx-btnPrimary', disabled: busy != null, onClick: recordDaily,
                title: '记录当前时点的账户当日盈亏快照（当日盈亏+总资产+现金）；今日已有记录则覆盖',
              }, busy === 'dayrec' ? '记录中…' : (dv?.items?.some((r) => r.date === dv.today) ? '重新记录今日（覆盖）' : '记录今日盈亏')),
              h('span', { className: 'htx-meta' }, dv ? `已记录 ${dv.totalDays ?? dv.items.length} 天${monthly.length ? ` · ${monthly.length} 个月` : ''}` : '')),
            daily.error ? h(ErrorBox, { error: daily.error })
              : !dv ? h(Spinner)
              : dv.items.length ? h('div', null,
                  monthly.length ? h('div', { style: { marginBottom: 12 } },
                    h('div', { className: 'htx-row', style: { marginBottom: 6 } },
                      h('p', { className: 'htx-metricLabel', style: { marginBottom: 0 } }, `按月累计（共 ${monthly.length} 个月，最近在前 · 点击月份可筛选下方每日明细）`),
                      activeMonth ? h('button', { className: 'htx-btn htx-btnSm', onClick: () => setDailyMonth(null) }, '显示全部月份') : null),
                    h('table', { className: 'htx-table' },
                      h('thead', null, h('tr', null, [
                        { label: '月份' },
                        { label: '记录天数', align: 'right' },
                        { label: '盈/亏天', align: 'right' },
                        { label: '月累计盈亏', align: 'right' },
                        { label: '日内最高累计', align: 'right' },
                        { label: '不操作盈亏', align: 'right' },
                        { label: '操作增量', align: 'right' },
                        { label: '最佳 / 最差单日', align: 'right' },
                        { label: '月末总资产', align: 'right' },
                      ].map((c) => h('th', { key: c.label, className: c.align === 'right' ? 'htx-num' : undefined }, c.label)))),
                      h('tbody', null, monthly.map((m) => {
                        const isSel = activeMonth === m.month;
                        const isCur = m.month === dv.today?.slice(0, 7);
                        const hasPartialBase = m.baseDays > 0 && m.baseDays < m.days;
                        const hasPartialOp = m.opDays > 0 && m.opDays < m.days;
                        const hasPartialMax = m.maxDays > 0 && m.maxDays < m.days;
                        const dayRangeTip = m.bestDay && m.worstDay
                          ? `最佳 ${m.bestDay.date}：${fmtSigned(m.bestDay.totalDayPnl)}\n最差 ${m.worstDay.date}：${fmtSigned(m.worstDay.totalDayPnl)}`
                          : undefined;
                        return h('tr', {
                          key: m.month,
                          onClick: () => setDailyMonth((cur) => (cur === m.month ? null : m.month)),
                          title: isSel ? '点击取消筛选，显示全部每日明细' : `点击筛选 ${m.month} 的每日明细`,
                          style: {
                            cursor: 'pointer',
                            fontWeight: isCur ? 600 : undefined,
                            background: isSel ? 'color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent)' : undefined,
                          },
                        },
                          h('td', null, m.month, isSel ? h('span', { className: 'htx-meta', style: { marginLeft: 6, fontSize: 10.5 } }, '已选') : null),
                          h('td', { className: 'htx-num' }, String(m.days)),
                          h('td', { className: 'htx-num', title: m.flatDays > 0 ? `${m.winDays} 盈 / ${m.lossDays} 亏 / ${m.flatDays} 平` : undefined }, `${m.winDays ?? 0}盈 / ${m.lossDays ?? 0}亏`),
                          h('td', { className: `htx-num ${pnlCls(m.totalDayPnl)}`, style: { fontWeight: 600 }, title: dayRangeTip }, fmtSigned(m.totalDayPnl)),
                          h('td', {
                            className: `htx-num ${pnlCls(m.totalMaxDayPnl)}`,
                            title: m.totalMaxDayPnl == null
                              ? '该月无日内最高采样数据'
                              : `各交易日日内最高盈亏之和${hasPartialMax ? `（仅 ${m.maxDays}/${m.days} 天有数据）` : ''}，非可实现收益，仅供复盘参考`,
                          },
                            fmtSigned(m.totalMaxDayPnl),
                            hasPartialMax ? h('span', { className: 'htx-meta', style: { marginLeft: 4, fontSize: 10.5 } }, `(${m.maxDays}天)`) : null),
                          h('td', {
                            className: `htx-num ${pnlCls(m.totalBaseDayPnl)}`,
                            title: hasPartialBase ? `仅 ${m.baseDays}/${m.days} 天有记录，不跨口径汇总` : undefined,
                          }, fmtSigned(m.totalBaseDayPnl)),
                          h('td', {
                            className: `htx-num ${pnlCls(m.totalOpDayPnl, true)}`,
                            title: hasPartialOp ? `仅统计含操作增量字段的 ${m.opDays}/${m.days} 个交易日` : undefined,
                          },
                            fmtSigned(m.totalOpDayPnl, false),
                            hasPartialOp ? h('span', { className: 'htx-meta', style: { marginLeft: 4, fontSize: 10.5 } }, `(${m.opDays}天)`) : null),
                          h('td', { className: 'htx-num', title: dayRangeTip },
                            m.bestDay && m.worstDay
                              ? (m.bestDay.date === m.worstDay.date
                                  ? h('span', { className: pnlCls(m.bestDay.totalDayPnl) }, fmtSigned(m.bestDay.totalDayPnl))
                                  : h('span', null,
                                      h('span', { className: pnlCls(m.bestDay.totalDayPnl) }, fmtSigned(m.bestDay.totalDayPnl)),
                                      ' / ',
                                      h('span', { className: pnlCls(m.worstDay.totalDayPnl) }, fmtSigned(m.worstDay.totalDayPnl))))
                              : '-'),
                          h('td', { className: 'htx-num', title: `${m.firstDate || ''} ~ ${m.lastDate || ''}${m.endCash != null ? `\n月末现金：${fmt(m.endCash)}` : ''}` }, m.endAssets != null ? fmt(m.endAssets) : '-'));
                      })),
                      monthly.length > 1 ? (() => {
                        let sumDays = 0, sumWin = 0, sumLoss = 0, sumDayPnl = 0, sumPnlDays = 0;
                        let sumBase = 0, allBaseFull = true, sumOp = 0, sumOpDays = 0;
                        let sumMax = 0, sumMaxDays = 0;
                        for (const m of monthly) {
                          sumDays += m.days || 0;
                          sumWin += m.winDays || 0;
                          sumLoss += m.lossDays || 0;
                          if (m.totalDayPnl != null) { sumDayPnl += m.totalDayPnl; sumPnlDays += 1; }
                          if (m.totalBaseDayPnl != null && m.baseDays === m.days && m.days > 0) sumBase += m.totalBaseDayPnl;
                          else allBaseFull = false;
                          if (m.totalOpDayPnl != null && m.opDays > 0) { sumOp += m.totalOpDayPnl; sumOpDays += m.opDays; }
                          if (m.totalMaxDayPnl != null && m.maxDays > 0) { sumMax += m.totalMaxDayPnl; sumMaxDays += m.maxDays; }
                        }
                        const totDay = sumPnlDays > 0 ? +sumDayPnl.toFixed(2) : null;
                        const totMax = sumMaxDays > 0 ? +sumMax.toFixed(2) : null;
                        const totBase = allBaseFull ? +sumBase.toFixed(2) : null;
                        const totOp = sumOpDays > 0 ? +sumOp.toFixed(2) : null;
                        const partialMaxAll = sumMaxDays > 0 && sumMaxDays < sumDays;
                        const partialOpAll = sumOpDays > 0 && sumOpDays < sumDays;
                        return h('tfoot', null, h('tr', { style: { fontWeight: 600, borderTop: '1px solid var(--dsw-alias-border-l2)' } },
                          h('td', null, '全部合计'),
                          h('td', { className: 'htx-num' }, String(dv.totalDays ?? sumDays)),
                          h('td', { className: 'htx-num' }, `${sumWin}盈 / ${sumLoss}亏`),
                          h('td', { className: `htx-num ${pnlCls(totDay)}` }, fmtSigned(totDay)),
                          h('td', {
                            className: `htx-num ${pnlCls(totMax)}`,
                            title: partialMaxAll ? `仅统计有日内最高数据的 ${sumMaxDays}/${sumDays} 个交易日；为各日盘中最高盈亏的直接加总，非可实现收益` : '各交易日日内最高盈亏的直接加总，非可实现收益',
                          },
                            fmtSigned(totMax),
                            partialMaxAll ? h('span', { className: 'htx-meta', style: { marginLeft: 4, fontSize: 10.5, fontWeight: 400 } }, `(${sumMaxDays}天)`) : null),
                          h('td', {
                            className: `htx-num ${pnlCls(totBase)}`,
                            title: !allBaseFull ? '部分历史月份无不操作基准字段，不跨口径汇总' : undefined,
                          }, fmtSigned(totBase)),
                          h('td', {
                            className: `htx-num ${pnlCls(totOp, true)}`,
                            title: partialOpAll ? `仅统计含操作增量字段的 ${sumOpDays}/${sumDays} 个交易日` : undefined,
                          },
                            fmtSigned(totOp, false),
                            partialOpAll ? h('span', { className: 'htx-meta', style: { marginLeft: 4, fontSize: 10.5, fontWeight: 400 } }, `(${sumOpDays}天)`) : null),
                          h('td', { className: 'htx-num' }, '-'),
                          h('td', { className: 'htx-num' }, '-')));
                      })() : null)) : null,
                  activeMonth ? h('div', { className: 'htx-row', style: { marginBottom: 6 } },
                    h('p', { className: 'htx-metricLabel', style: { marginBottom: 0 } }, `每日明细（${activeMonth} · ${dailyRows.length} 天）`),
                    h('button', { className: 'htx-btn htx-btnSm', onClick: () => setDailyMonth(null) }, '显示全部')) : null,
                  h('table', { className: 'htx-table' },
                    h('thead', null, h('tr', null, [
                      { label: '日期' },
                      { label: '当日盈亏', align: 'right' },
                      { label: '日内最高', align: 'right' },
                      { label: '日内最低', align: 'right' },
                      { label: '不操作盈亏', align: 'right' },
                      { label: '操作增量', align: 'right' },
                      { label: '总资产', align: 'right' },
                      { label: '现金', align: 'right' },
                      { label: '持仓数', align: 'right' },
                      { label: '来源' },
                      { label: '记录时间' },
                    ].map((c) => h('th', { key: c.label, className: c.align === 'right' ? 'htx-num' : undefined }, c.label)))),
                    h('tbody', null, dailyRows.map((r) => h('tr', { key: r.date, style: r.date === dv.today ? { fontWeight: 600 } : undefined },
                      h('td', null, r.date),
                      h('td', { className: 'htx-num ' + ((r.totalDayPnl ?? 0) >= 0 ? 'htx-up' : 'htx-down') }, r.totalDayPnl == null ? '-' : `${r.totalDayPnl >= 0 ? '+' : ''}${fmt(r.totalDayPnl)}`),
                      extremeCell(r.maxDayPnl, r.maxDayPnlAt, '最高'),
                      extremeCell(r.minDayPnl, r.minDayPnlAt, '最低'),
                      h('td', { className: 'htx-num ' + (r.totalBaseDayPnl == null ? '' : r.totalBaseDayPnl >= 0 ? 'htx-up' : 'htx-down') }, r.totalBaseDayPnl == null ? '-' : `${r.totalBaseDayPnl >= 0 ? '+' : ''}${fmt(r.totalBaseDayPnl)}`),
                      h('td', { className: 'htx-num ' + (r.totalOpDayPnl == null || r.totalOpDayPnl === 0 ? '' : r.totalOpDayPnl > 0 ? 'htx-up' : 'htx-down') }, r.totalOpDayPnl == null ? '-' : `${r.totalOpDayPnl > 0 ? '+' : ''}${fmt(r.totalOpDayPnl)}`),
                      h('td', { className: 'htx-num' }, fmt(r.totalAssets)),
                      h('td', { className: 'htx-num' }, fmt(r.cash)),
                      h('td', { className: 'htx-num' }, String(r.positions ?? '-')),
                      h('td', null, r.source === 'auto' ? '自动' : '手动'),
                      h('td', { className: 'htx-meta' }, bjStamp(r.recordedAt, 16, 5) || '-'))))))
              : h('p', { className: 'htx-meta' }, '暂无每日盈亏记录。点击「记录今日盈亏」手动记录，或等交易日 15:00 后自动记录。'));
        })() : null);
    }

    // ---------- 回测 ----------
    function BacktestView() {
      const [form, setForm] = useState({ symbol: '600519', strategy: 'ma_cross', limit: '250', initial: '100000', fast: '5', slow: '20' });
      const [run, setRun] = useState(null);
      const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
      const submit = () => {
        const args = { symbol: form.symbol.trim(), strategy: form.strategy, limit: Number(form.limit) || 250, initial: Number(form.initial) || 100000 };
        if (form.strategy === 'ma_cross') { args.fast = Number(form.fast) || 5; args.slow = Number(form.slow) || 20; }
        setRun({ ...args });
      };
      const data = useData(() => (run ? api('backtest', run) : Promise.resolve(null)), [run]);
      const v = data.value;
      return h('div', null,
        h('div', { className: 'htx-toolbar' },
          h(Field, { label: '代码' }, h('input', { className: 'htx-input', style: { width: 100 }, value: form.symbol, onChange: set('symbol') })),
          h(Field, { label: '策略' },
            h('select', { className: 'htx-input', value: form.strategy, onChange: set('strategy') },
              h('option', { value: 'ma_cross' }, '双均线'), h('option', { value: 'macd_cross' }, 'MACD'), h('option', { value: 'rsi_reversal' }, 'RSI 超买超卖'))),
          form.strategy === 'ma_cross' ? h(Field, { label: '快 / 慢线' },
            h('span', { style: { display: 'flex', gap: 4 } },
              h('input', { className: 'htx-input', style: { width: 52 }, value: form.fast, onChange: set('fast') }),
              h('input', { className: 'htx-input', style: { width: 52 }, value: form.slow, onChange: set('slow') }))) : null,
          h(Field, { label: 'K线数' }, h('input', { className: 'htx-input', style: { width: 72 }, value: form.limit, onChange: set('limit') })),
          h(Field, { label: '初始资金' }, h('input', { className: 'htx-input', style: { width: 96 }, value: form.initial, onChange: set('initial') })),
          h('button', { className: 'htx-btn htx-btnPrimary', onClick: submit }, '运行')),
        data.error ? h(ErrorBox, { error: data.error })
          : !run ? h(Empty, { text: '设置策略参数', hint: '选择策略与标的，点击「运行」开始回测' })
          : data.loading ? h(Spinner)
          : h('div', null,
              h('div', { className: 'htx-metrics' },
                h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '期末资金'), h('p', { className: 'htx-metricValue' }, fmt(v.final))),
                h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '总收益'), h('p', { className: 'htx-metricValue ' + (v.totalReturnPct >= 0 ? 'htx-up' : 'htx-down') }, `${v.totalReturnPct}%`)),
                h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '最大回撤'), h('p', { className: 'htx-metricValue' }, `${v.maxDrawdownPct}%`)),
                h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '夏普'), h('p', { className: 'htx-metricValue' }, fmt(v.sharpe))),
                h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '交易 / 胜率'), h('p', { className: 'htx-metricValue' }, `${v.tradeCount} / ${fmt(v.winRate)}%`))),
              h(CurveChart, { values: v.equityCurve, baseline: v.initial, height: 180 }),
              h('div', { className: 'htx-callout', style: { marginTop: 10 } }, '以上为历史数据回测，不构成投资建议，未来表现不可预知。')));
    }

    // ---------- 资讯 ----------
    // ---------- 龙虎榜（独立 Tab） ----------
    function LhbView() {
      const [onlyWatch, setOnlyWatch] = useState(false);
      const [sort, setSort] = useState({ key: null, dir: null });
      const [adding, setAdding] = useState(null);
      const data = useData(() => api('news', { type: 'lhb', count: 50 }), [], { refreshMs: 120_000 });
      const watch = useData(() => api('watchlist.list'), [], { refreshMs: 60000 });
      const items = data.value?.items || [];

      const quickAdd = async (code) => {
        const c = String(code ?? '').trim();
        if (!/^\d{6}$/.test(c)) { notifyError(`无效代码：${code}`); return; }
        if (adding === c) return;
        setAdding(c);
        try {
          const v = await api('watchlist.add', { symbols: [c] });
          if (v.added?.length) notifyOk(`已加入自选：${c}`);
          else notifyWarn(`${c} 已在自选`);
        } catch (e) { notifyError(`加入自选失败：${e.message}`); }
        finally { setAdding(null); }
      };
      const yi = (v) => (v / 1e8).toFixed(2);
      const pct = (v) => (v == null ? '-' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`);

      const watchRows = watch.value?.items || [];
      const watchCodes = new Set(watchRows.map((w) => w.symbol));
      const watchNames = watchRows.map((w) => w.name).filter((n) => n && n.length >= 2);
      const isWatched = (r) => watchCodes.has(String(r.code)) || watchNames.some((n) => (r.title || '').includes(n));
      const itemsFiltered = onlyWatch ? items.filter(isWatched) : items;

      const lhbAgg = (() => {
        const map = new Map();
        for (const it of itemsFiltered) {
          const cur = map.get(it.code);
          if (!cur) { map.set(it.code, { ...it, reasons: [it.reason || '—'] }); continue; }
          if (it.reason && !cur.reasons.includes(it.reason)) cur.reasons.push(it.reason);
          if (Math.abs(it.netBuyAmt) > Math.abs(cur.netBuyAmt)) { cur.netBuyAmt = it.netBuyAmt; cur.buyAmt = it.buyAmt; cur.sellAmt = it.sellAmt; }
        }
        const rows = [...map.values()];
        const buyers = rows.filter((x) => x.netBuyAmt > 0).sort((a, b) => b.netBuyAmt - a.netBuyAmt);
        const sellers = rows.filter((x) => x.netBuyAmt <= 0).sort((a, b) => a.netBuyAmt - b.netBuyAmt);
        const dates = [...new Set(items.map((x) => x.date))].sort().reverse();
        return { rows, buyers, sellers, dates };
      })();
      const topBuy = lhbAgg.buyers[0];
      const topSell = lhbAgg.sellers[0];
      const sumBuy = lhbAgg.buyers.reduce((a, b) => a + b.netBuyAmt, 0);
      const sumSellAbs = Math.abs(lhbAgg.sellers.reduce((a, b) => a + b.netBuyAmt, 0));
      const chartRows = [...lhbAgg.buyers.slice(0, 7), ...lhbAgg.sellers.slice(0, 5)].sort((a, b) => b.netBuyAmt - a.netBuyAmt);
      const maxAbs = Math.max(1, ...chartRows.map((r) => Math.abs(r.netBuyAmt)));

      const columns = [
        { label: '名称', render: (r) => h('span', { style: { fontWeight: 600 } }, r.name) },
        { label: '代码', render: (r) => h('span', { style: { fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-tertiary)' } }, r.code) },
        { label: '收盘', render: (r) => r.close, align: 'right' },
        { label: '涨跌幅', render: (r) => pct(r.changeRate), className: (r) => (r.changeRate >= 0 ? 'htx-up' : 'htx-down'), align: 'right' },
        { label: '净买额(亿)', render: (r) => yi(r.netBuyAmt), className: (r) => (r.netBuyAmt >= 0 ? 'htx-up' : 'htx-down'), align: 'right', sortable: true, sortValue: (r) => r.netBuyAmt },
        { label: '总成交(亿)', render: (r) => ((r.buyAmt + r.sellAmt) / 2 / 1e8).toFixed(2), align: 'right' },
        { label: '换手%', render: (r) => r.turnover, align: 'right' },
        { label: '上榜原因', render: (r) => h('div', { className: 'htx-reasonChips' }, r.reasons.slice(0, 3).map((x, i) => h('span', { key: i, className: 'htx-reasonChip', title: x }, x.length > 18 ? x.slice(0, 17) + '…' : x))) },
        { label: '', render: (r) => h('button', { className: 'htx-btn htx-btnSm', disabled: adding === String(r.code), onClick: () => quickAdd(r.code) }, adding === String(r.code) ? '加入中…' : '+ 自选') },
      ];
      const onSort = (key) => setSort((s0) => (s0.key !== key ? { key, dir: 'desc' } : s0.dir === 'desc' ? { key, dir: 'asc' } : { key: null, dir: null }));
      const sortCol = sort.key && sort.dir ? columns.find((c) => c.label === sort.key) : null;
      const displayRows = sortCol && sortCol.sortValue
        ? [...lhbAgg.rows].sort((a, b) => {
            const va = sortCol.sortValue(a), vb = sortCol.sortValue(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return sort.dir === 'asc' ? va - vb : vb - va;
          })
        : lhbAgg.rows;

      return h('div', null,
        h('div', { className: 'htx-toolbar' },
          h('label', { className: 'htx-watchToggle', title: '只显示自选股相关的上榜个股' },
            h('input', { type: 'checkbox', checked: onlyWatch, onChange: (e) => setOnlyWatch(e.target.checked) }),
            '只看自选'),
          h('span', { className: 'htx-meta' },
            `龙虎榜 ${onlyWatch ? `${displayRows.length}/${items.length}` : items.length} 条`,
            data.updatedAt ? ` · ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
            data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, ' · 刷新失败') : null),
          h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload() })),
        data.error ? h(ErrorBox, { error: data.error }) : data.loading && !items.length ? h(Spinner)
          : !items.length ? h(Empty, { text: '暂无龙虎榜数据', hint: '换个时间再试' })
          : onlyWatch && !itemsFiltered.length ? h(Empty, { text: '自选股相关的上榜个股暂无', hint: '关闭「只看自选」查看全部' })
          : h('div', null,
            h('div', { className: 'htx-sumCard' },
              h('b', null, `${lhbAgg.rows.length} 家上榜`),
              `（${lhbAgg.dates.length > 1 ? lhbAgg.dates.join('、') : lhbAgg.dates[0] || ''}）：机构/营业部合计`,
              h('b', { className: 'htx-up' }, ` 净买 ${yi(sumBuy)} 亿`),
              '、',
              h('b', { className: 'htx-down' }, `净卖 ${yi(sumSellAbs)} 亿`),
              '。资金分歧最大的是 ',
              topBuy ? h('b', null, `${topBuy.name}（净买 ${yi(topBuy.netBuyAmt)} 亿，${pct(topBuy.changeRate)}）`) : null,
              topBuy && topSell ? '；' : null,
              topSell ? h('b', null, `${topSell.name}（净卖 ${yi(Math.abs(topSell.netBuyAmt))} 亿，${pct(topSell.changeRate)}）`) : null,
              '。'),
            h('div', { className: 'htx-metrics' },
              h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '上榜家数'), h('p', { className: 'htx-metricValue' }, String(lhbAgg.rows.length))),
              h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '净买合计(亿)'), h('p', { className: 'htx-metricValue htx-up' }, yi(sumBuy))),
              h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '净卖合计(亿)'), h('p', { className: 'htx-metricValue htx-down' }, yi(sumSellAbs))),
              topBuy ? h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '净买王'), h('p', { className: 'htx-metricValue' }, topBuy.name)) : null,
              topSell ? h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '净卖王'), h('p', { className: 'htx-metricValue' }, topSell.name)) : null),
            chartRows.length ? h('div', { className: 'htx-card' },
              h('h3', { className: 'htx-cardTitle' }, '多空分歧榜（净买 ←→ 净卖，点行加入自选）'),
              h('div', { className: 'htx-lhbChart' },
                chartRows.map((r) => {
                  const w = `${(Math.abs(r.netBuyAmt) / maxAbs * 50).toFixed(1)}%`;
                  const buy = r.netBuyAmt > 0;
                  return h('div', {
                    key: `${r.code}-${r.reason}`, className: 'htx-lhbRow',
                    title: adding === String(r.code) ? '加入中…' : '点击加入自选',
                    style: adding === String(r.code) ? { opacity: 0.55, cursor: 'wait' } : undefined,
                    onClick: () => quickAdd(r.code),
                  },
                    h('span', { className: 'htx-lhbName' }, r.name),
                    h('div', { className: 'htx-lhbTrack' },
                      h('div', { className: `htx-lhbBar ${buy ? 'buy' : 'sell'}`, style: { width: w } })),
                    h('span', { className: `htx-lhbAmt ${buy ? 'htx-up' : 'htx-down'}` }, `${buy ? '+' : ''}${yi(r.netBuyAmt)} 亿`));
                }))) : null,
            displayRows.length ? h('div', { className: 'htx-card', style: { paddingTop: 10 } },
              h(DataTable, { columns, rows: displayRows, getKey: (r) => `${r.code}-${r.reason}`, sort, onSortChange: onSort })) : null));
    }

    // ---------- 资讯共用：分类规则 + 自选匹配 + 加自选 ----------
    const NEWS_CATS = [
      { key: 'reg', label: '监管动态', words: ['证监会', '交易所', '上交所', '深交所', '北交所', '立案', '处罚', '监管函', '问询', '纪律处分', '先行赔付', '违法', '虚假陈述'] },
      { key: 'macro', label: '宏观', words: ['央行', '美联储', '国务院', '财政部', '统计局', 'GDP', 'CPI', 'PMI', 'LPR', '降准', '降息', '加息', '外汇', '汇率', '国债', '关税', '伊朗', '中东'] },
      { key: 'mkt', label: '市场行情', words: ['指数', '沪指', '深成指', '创业板', '科创', '涨停', '跌停', '成交额', '北向', '两融', '期货', '黄金', '原油', '钯金', '美元', '盎司', '涨%', '跌%'] },
    ];
    const ANN_CATS = [
      { key: 'perf', label: '业绩报告', words: ['业绩', '季报', '半年报', '年报', '快报', '预告', '说明会'] },
      { key: 'incentive', label: '股权激励', words: ['激励', '员工持股'] },
      { key: 'ma', label: '投资并购', words: ['重组', '收购', '合并', '要约', '购买', '出售资产', '对外投资', '土地', '项目'] },
      { key: 'shares', label: '增减持回购', words: ['增持', '减持', '回购', '质押'] },
      { key: 'dividend', label: '分红派息', words: ['分红', '派息', '利润分配', '权益分派'] },
      { key: 'raise', label: '融资发行', words: ['定增', '非公开发行', '发行', '募集', '可转债'] },
      { key: 'gov', label: '公司治理', words: ['股东会', '董事会', '监事会', '决议', '法律意见', '章程', '换届', '提名', '自查'] },
    ];
    const catClassOf = (key) => (key === 'reg' ? 'htx-tagReg' : key === 'macro' ? 'htx-tagMacro' : key === 'mkt' ? 'htx-tagMkt' : 'htx-tagOther');

    /** 自选匹配：代码精确命中，或自选股名称出现在标题/摘要/正文里。 */
    function useWatchMatch() {
      const watch = useData(() => api('watchlist.list'), [], { refreshMs: 60_000 });
      const rows = watch.value?.items || [];
      const byCode = new Map(rows.map((w) => [w.symbol, w]));
      const matchWatch = (n) => {
        if (n.code && byCode.has(String(n.code))) return true;
        const text = `${n.title || ''}${n.summary || ''}${n.text || ''}`;
        return rows.some((w) => w.name && w.name.length >= 2 && text.includes(w.name));
      };
      return { watch, rows, matchWatch };
    }

    /** 加入自选：带 6 位代码校验与防重复点击。 */
    function useQuickAdd() {
      const [adding, setAdding] = useState(null);
      const quickAdd = async (code) => {
        const c = String(code ?? '').trim();
        if (!/^\d{6}$/.test(c)) { notifyError(`无效代码：${code}`); return; }
        if (adding === c) return;
        setAdding(c);
        try {
          const v = await api('watchlist.add', { symbols: [c] });
          if (v.added?.length) notifyOk(`已加入自选：${c}`);
          else notifyWarn(`${c} 已在自选`);
        } catch (e) { notifyError(`加入自选失败：${e.message}`); }
        finally { setAdding(null); }
      };
      return { adding, quickAdd };
    }

    // ---------- 快讯（顶部 Tab） ----------
    function NewsFlashView() {
      const [cat, setCat] = useState(null);
      const [onlyWatch, setOnlyWatch] = useState(false);
      const data = useData(() => api('news', { type: 'news', count: 30 }), [], { refreshMs: 120_000 });
      const { watch, matchWatch } = useWatchMatch();
      const items = data.value?.items || [];
      const itemsWatched = onlyWatch ? items.filter(matchWatch) : items;
      const withCat = itemsWatched.map((n) => {
        const text = `${n.title || ''}${n.summary || ''}`;
        const hit = NEWS_CATS.find((c) => c.words.some((w) => text.includes(w)));
        return { ...n, cat: hit ? hit.key : 'other', catLabel: hit ? hit.label : '其他' };
      });
      const catCount = (key) => withCat.filter((x) => x.cat === key).length;
      const cats = NEWS_CATS.map((c) => ({ ...c, count: catCount(c.key) })).filter((c) => c.count > 0);
      const otherCount = withCat.filter((x) => x.cat === 'other').length;
      const filtered = cat ? withCat.filter((x) => x.cat === cat) : withCat;
      const tagFor = (key) => h('span', { className: `htx-tag ${catClassOf(key)}` }, (NEWS_CATS.find((c) => c.key === key)?.label) || '其他');

      const groups = (() => {
        const out = [];
        let cur = null;
        for (const n of filtered) {
          const date = (n.showTime || '').slice(0, 10) || '未知';
          if (!cur || cur.date !== date) { cur = { date, items: [] }; out.push(cur); }
          cur.items.push(n);
        }
        return out;
      })();
      const lastHourCount = withCat.filter((n) => {
        const t = Date.now() - new Date((n.showTime || '').replace(' ', 'T') + '+08:00').getTime();
        return t >= 0 && t < 3600_000;
      }).length;
      const regCount = catCount('reg');
      const macroCount = catCount('macro');

      return h('div', null,
        h('div', { className: 'htx-toolbar' },
          h('label', { className: 'htx-watchToggle', title: '只显示标题/摘要中提到自选股的快讯' },
            h('input', { type: 'checkbox', checked: onlyWatch, onChange: (e) => setOnlyWatch(e.target.checked) }),
            '只看自选'),
          h('span', { className: 'htx-meta' },
            `快讯 ${onlyWatch ? `${filtered.length}/${items.length}` : items.length} 条`,
            onlyWatch && watch.loading ? ' · 自选加载中' : '',
            data.updatedAt ? ` · ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
            data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, ' · 刷新失败') : null),
          h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload() })),

        data.error ? h(ErrorBox, { error: data.error }) : data.loading && !items.length ? h(Spinner)
          : !items.length ? h(Empty, { text: '暂无快讯', hint: '稍后再试' })
          : onlyWatch && !filtered.length ? h(Empty, { text: '自选股相关的快讯暂无', hint: '关闭「只看自选」查看全部' })
          : h('div', null,
            h('div', { className: 'htx-metrics' },
              h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '快讯总数'), h('p', { className: 'htx-metricValue' }, String(items.length))),
              h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '最近 1 小时'), h('p', { className: 'htx-metricValue' }, String(lastHourCount))),
              h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '监管动态'), h('p', { className: 'htx-metricValue' }, String(regCount))),
              h('div', { className: 'htx-metric' }, h('p', { className: 'htx-metricLabel' }, '宏观'), h('p', { className: 'htx-metricValue' }, String(macroCount)))),
            (cats.length || otherCount) ? h('div', { className: 'htx-catChips' },
              h('button', { type: 'button', className: 'htx-catChip', 'aria-pressed': cat == null, onClick: () => setCat(null) }, '全部', h('b', null, String(withCat.length))),
              cats.map((c) => h('button', { key: c.key, type: 'button', className: 'htx-catChip', 'aria-pressed': cat === c.key, onClick: () => setCat(cat === c.key ? null : c.key) }, c.label, h('b', null, String(c.count)))),
              otherCount ? h('button', { type: 'button', className: 'htx-catChip', 'aria-pressed': cat === 'other', onClick: () => setCat(cat === 'other' ? null : 'other') }, '其他', h('b', null, String(otherCount))) : null) : null,
            regCount ? h('div', { className: 'htx-sumCard', style: { borderInlineStartColor: 'var(--dsw-alias-state-error-primary)' } },
              h('b', null, '监管动态提醒：'), '近期有 ', h('b', { className: 'htx-up' }, `${regCount} 条监管相关`),
              ' 快讯——', withCat.filter((x) => x.cat === 'reg').slice(0, 2).map((x) => x.title).join('；') || '',
              '。相关个股请留意公告与风险提示。') : null,
            h('ul', { className: 'htx-tl' },
              groups.flatMap((g0) => [
                h('li', { key: `d-${g0.date}`, className: 'htx-tlDate', style: { position: 'static', listStyle: 'none' } }, g0.date),
                ...g0.items.map((n, i) => h('li', { key: `${g0.date}-${i}`, className: n.cat === 'other' ? '' : n.cat },
                  h('span', { className: 'htx-tlTime' }, (n.showTime || '').slice(11, 16)),
                  h('span', { className: 'htx-tlDot' }),
                  h('div', { className: 'htx-tlTitle' }, n.title || n.summary, tagFor(n.cat)),
                  n.summary && n.summary !== n.title ? h('div', { className: 'htx-tlSum' }, n.summary) : null)),
              ]))));
    }

    // ---------- 公告（顶部 Tab） ----------
    function AnnouncementView() {
      const [cat, setCat] = useState(null);
      const [onlyWatch, setOnlyWatch] = useState(false);
      const [symbol, setSymbol] = useState('');
      const [run, setRun] = useState({ type: 'announcement', count: 30 });
      const data = useData(() => api('news', run), [run]);
      const { watch, matchWatch } = useWatchMatch();
      const { adding, quickAdd } = useQuickAdd();
      const items = data.value?.items || [];
      const itemsWatched = onlyWatch ? items.filter(matchWatch) : items;
      const withCat = itemsWatched.map((n) => {
        const text = `${n.title || ''}${n.summary || ''}`;
        const hit = ANN_CATS.find((c) => c.words.some((w) => text.includes(w)));
        return { ...n, cat: hit ? hit.key : 'other', catLabel: hit ? hit.label : '其他' };
      });
      const catCount = (key) => withCat.filter((x) => x.cat === key).length;
      const cats = ANN_CATS.map((c) => ({ ...c, count: catCount(c.key) })).filter((c) => c.count > 0);
      const otherCount = withCat.filter((x) => x.cat === 'other').length;
      const filtered = cat ? withCat.filter((x) => x.cat === cat) : withCat;
      const tagFor = (key) => h('span', { className: `htx-tag ${catClassOf(key)}` }, (ANN_CATS.find((c) => c.key === key)?.label) || '其他');
      const query = () => setRun({ type: 'announcement', ...(symbol.trim() ? { symbol: symbol.trim() } : {}), count: 30 });

      return h('div', null,
        h('div', { className: 'htx-toolbar' },
          h(Field, { label: '代码（可空）' },
            h('span', { style: { display: 'flex', gap: 4 } },
              h('input', { className: 'htx-input', style: { width: 110 }, placeholder: '600519', value: symbol, onChange: (e) => setSymbol(e.target.value), onKeyDown: (e) => e.key === 'Enter' && query() }),
              h('button', { className: 'htx-btn htx-btnSm', onClick: query }, '查询'))),
          h('label', { className: 'htx-watchToggle', title: '只显示自选股的公告（按代码 + 名称匹配）' },
            h('input', { type: 'checkbox', checked: onlyWatch, onChange: (e) => setOnlyWatch(e.target.checked) }),
            '只看自选'),
          h('span', { className: 'htx-meta' },
            `公告 ${onlyWatch ? `${filtered.length}/${items.length}` : items.length} 条`,
            onlyWatch && watch.loading ? ' · 自选加载中' : '',
            data.updatedAt ? ` · ${new Date(data.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
            data.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${data.error}` }, ' · 刷新失败') : null),
          h(RefreshBtn, { busy: data.refreshing, onClick: () => data.reload() })),

        data.error ? h(ErrorBox, { error: data.error }) : data.loading && !items.length ? h(Spinner)
          : !items.length ? h(Empty, { text: '暂无公告', hint: '换个代码或稍后再试' })
          : onlyWatch && !filtered.length ? h(Empty, { text: '自选股相关的公告暂无', hint: '关闭「只看自选」查看全部' })
          : h('div', null,
            (cats.length || otherCount) ? h('div', { className: 'htx-catChips' },
              h('button', { type: 'button', className: 'htx-catChip', 'aria-pressed': cat == null, onClick: () => setCat(null) }, '全部', h('b', null, String(withCat.length))),
              cats.map((c) => h('button', { key: c.key, type: 'button', className: 'htx-catChip', 'aria-pressed': cat === c.key, onClick: () => setCat(cat === c.key ? null : c.key) }, c.label, h('b', null, String(c.count)))),
              otherCount ? h('button', { type: 'button', className: 'htx-catChip', 'aria-pressed': cat === 'other', onClick: () => setCat(cat === 'other' ? null : 'other') }, '其他', h('b', null, String(otherCount))) : null) : null,
            h('ul', { className: 'htx-tl', style: { paddingInlineStart: 0 } },
              filtered.map((n, i) => h('li', { key: i, style: { listStyle: 'none', paddingInlineStart: 0 } },
                h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '7px 4px', borderBottom: '0.5px solid var(--dsw-alias-border-l3)' } },
                  h('span', { className: 'htx-tlDate', style: { margin: 0, flex: 'none', minWidth: 56 } }, (n.noticeDate || '').slice(0, 10)),
                  h('span', { className: 'htx-badge htx-badgeFlat', style: { flex: 'none' }, title: n.code || '' }, `${n.name || n.code || '—'}`),
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { className: 'htx-tlTitle', style: { fontWeight: 500 } }, n.title, tagFor(n.cat))),
                  h('button', { className: 'htx-btn htx-btnSm', style: { flex: 'none' }, disabled: adding === String(n.code), onClick: () => quickAdd(n.code) }, adding === String(n.code) ? '加入中…' : '+ 自选')))))));
    }

    // ---------- 微博（顶部 Tab） ----------
    function WeiboView() {
      const [onlyWatch, setOnlyWatch] = useState(false);
      const [wUser, setWUser] = useState(null);
      const [page, setPage] = useState(1);
      const [pageSize, setPageSize] = useState(100); // 默认每页 100 条（服务端上限 200）
      const modelOpts = useData(() => api('weibo.model.options'), []);
      const modelCur = useData(() => api('weibo.model.get'), []);
      const [savingModel, setSavingModel] = useState(false);
      const wb = useData(() => api('weibo', { page, pageSize, ...(wUser ? { userId: wUser } : {}) }), [wUser, page, pageSize], { refreshMs: 120_000 });
      // 提取任务：Host 侧后台运行，这里只轮询进度（离开页面也不会中断）
      const task = useData(() => api('weibo.task'), [], { refreshMs: 3_000 });
      const running = task.value?.status === 'running';
      const taskSeen = useRef(null);
      const { watch, rows: watchRows, matchWatch } = useWatchMatch();
      const raw = wb.value?.items || [];
      const bloggers = wb.value?.bloggers || [];
      const totalN = wb.value?.total || 0;
      const bloggerNames = new Set(watchRows.map((w) => w.name).filter(Boolean));
      const filtered = onlyWatch ? raw.filter(matchWatch) : raw;
      const pending = raw.filter((w) => !w.extracted).length;
      const maxPage = Math.max(1, Math.ceil((totalN || raw.length || 1) / pageSize));
      // 数据变少或翻到最后一页之后时，把页码拉回有效范围（crawler 越界页返回空列表但 total 仍有效）
      useEffect(() => { if (totalN > 0 && page > maxPage) setPage(maxPage); }, [totalN, page, maxPage]);
      // 切换博主筛选回到第 1 页
      const pickUser = (id) => { setWUser(id); setPage(1); };

      const setModel = async (value) => {
        if (savingModel) return;
        setSavingModel(true);
        try {
          if (!value) { const r = await api('weibo.model.set', {}); notifyOk(r.message || '已恢复默认'); }
          else {
            const [provider, model] = value.split('/');
            const r = await api('weibo.model.set', { provider, model });
            notifyOk(r.message || '已更新');
          }
          modelCur.reload();
        } catch (e) { notifyError(`设置提取模型失败：${e.message}`); modelCur.reload(); }
        finally { setSavingModel(false); }
      };

      const extractStocks = async () => {
        if (running) { void api('weibo.cancel').then(() => task.reload()).catch(() => {}); return; }
        try {
          const r = await api('weibo.extract', { batch: 20 });
          notifyOk(r.message || '提取任务已启动');
          task.reload();
        } catch (e) { notifyError(`启动提取失败：${e.message}`); }
      };

      // 任务结束：提示汇总并刷新列表（含切走再回来的情况）
      useEffect(() => {
        const t = task.value;
        if (!t || !t.id || t.status === 'running') return;
        if (taskSeen.current === `${t.id}:${t.status}`) return;
        taskSeen.current = `${t.id}:${t.status}`;
        if (t.status === 'done' || t.status === 'cancelled') {
          if (t.processed) {
            const parts = [`提取完成：处理 ${t.processed} 条微博`];
            if (t.added?.length) parts.push(`新增自选 ${t.added.length} 只`);
            if (t.updated?.length) parts.push(`更新提及 ${t.updated.length} 只`);
            if (!t.withStocks) parts.push('未识别到个股');
            notifyOk(parts.join('，'));
          }
        } else if (t.status === 'error' || t.status === 'interrupted') {
          notifyError(`提取任务中断：${t.error || '未知原因'}`);
        }
        wb.reload();
      }, [task.value]);

      return h('div', null,
        h('div', { className: 'htx-toolbar' },
          h('label', { className: 'htx-watchToggle', title: '只显示正文中提到自选股的微博' },
            h('input', { type: 'checkbox', checked: onlyWatch, onChange: (e) => setOnlyWatch(e.target.checked) }),
            '只看自选'),
          h('span', { className: 'htx-meta' },
            `微博 ${onlyWatch ? `${filtered.length}/${raw.length}` : raw.length}/${totalN} 条 · 未提取 ${pending}`,
            running ? ` · 后台提取中 ${task.value.processed || 0} 条` : '',
            onlyWatch && watch.loading ? ' · 自选加载中' : '',
            wb.updatedAt ? ` · ${new Date(wb.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '',
            wb.error ? h('span', { className: 'htx-metaWarn', title: `刷新失败：${wb.error}` }, ' · 刷新失败') : null),
          h('select', {
            className: 'htx-input htx-modelSel', title: '提取任务使用的模型（后台任务专用，与对话框无关）',
            disabled: savingModel || running,
            value: (modelCur.value?.override ? `${modelCur.value.override.provider}/${modelCur.value.override.model}` : ''),
            onChange: (e) => setModel(e.target.value),
          },
            h('option', { value: '' }, '跟随默认模型'),
            (modelOpts.value?.options || []).map((o) => h('option', { key: `${o.provider}/${o.model}`, value: `${o.provider}/${o.model}` }, `${o.provider} · ${o.model}`))),
          h('button', {
            className: `htx-btn htx-btnSm ${running ? 'htx-btnWarn' : 'htx-btnPrimary'}`,
            title: running
              ? '任务在后台运行（离开页面不中断），点击停止'
              : '把未提取的微博交给模型解析 A股标的并写入自选；后台运行，离开页面不中断',
            onClick: extractStocks,
          }, running
            ? `提取中 ${task.value?.processed || 0}${task.value?.remaining != null ? `/${(task.value.processed || 0) + (task.value.remaining || 0)}` : ''} · 点此停止`
            : `提取股票${pending ? ` (${pending})` : ''}`),
          h(RefreshBtn, { busy: wb.refreshing, onClick: () => wb.reload() })),

        wb.error ? h(ErrorBox, { error: `微博服务不可用：${wb.error}` }) : wb.loading && !raw.length ? h(Spinner)
          : !raw.length ? h(Empty, { text: '暂无微博', hint: '请确认 Weibo Crawler 服务已运行（默认 127.0.0.1:15001）' })
          : !filtered.length ? h(Empty, { text: '自选股相关的微博暂无', hint: '关闭「只看自选」查看全部' })
          : h('div', null,
            bloggers.length ? h('div', { className: 'htx-catChips' },
              h('button', { type: 'button', className: 'htx-catChip', 'aria-pressed': wUser == null, onClick: () => pickUser(null) }, '全部博主', h('b', null, String(totalN))),
              bloggers.map((b) => h('button', {
                key: b.userId, type: 'button', className: 'htx-catChip',
                'aria-pressed': wUser === b.userId,
                onClick: () => pickUser(wUser === b.userId ? null : b.userId),
                title: `只看 @${b.name}`,
              }, `@${b.name}`))) : null,
            h('ul', { className: 'htx-tl' },
              filtered.map((w, i) => h('li', { key: w.id || i, className: bloggerNames.has(w.screenName) ? 'reg' : '' },
                h('span', { className: 'htx-tlTime' }, (w.createdAt || '').slice(5, 16)),
                h('span', { className: 'htx-tlDot' }),
                h('div', { className: 'htx-tlTitle' },
                  `@${w.screenName}`,
                  h('span', { className: 'htx-reasonChip', title: '点赞/评论/转发' }, `赞${w.attitudes} 评${w.comments} 转${w.reposts}`),
                  bloggerNames.has(w.screenName) ? h('span', { className: 'htx-tag htx-tagReg' }, '已监控') : null,
                  w.extracted ? h('span', {
                    className: 'htx-tag htx-tagExtracted',
                    title: `已提取 ${w.extracted.stocks?.length || 0} 只（${bjStamp(w.extracted.at, 16, 5) || '-'}）`,
                  }, `已提取${w.extracted.stocks?.length ? ` ${w.extracted.stocks.length}` : ''}`) : null),
                h('div', { className: 'htx-tlSum', style: { WebkitLineClamp: 4 } }, (w.text || '').replace(/\s+/g, ' ').trim()),
                w.extracted?.stocks?.length ? h('div', { className: 'htx-reasonChips', style: { marginTop: 3 } },
                  w.extracted.stocks.map((st) => h('span', { key: st.code, className: 'htx-reasonChip', title: st.code }, st.name || st.code))) : null))),
              h('div', { className: 'htx-toolbar', style: { marginTop: 4 } },
                h('span', { className: 'htx-meta' }, `第 ${Math.min(page, maxPage)}/${maxPage} 页 · 共 ${totalN} 条 · 每页 ${pageSize} 条`),
                h('button', { className: 'htx-btn htx-btnSm', disabled: page <= 1, onClick: () => setPage(1) }, '首页'),
                h('button', { className: 'htx-btn htx-btnSm', disabled: page <= 1, onClick: () => setPage(page - 1) }, '上一页'),
                h('button', { className: 'htx-btn htx-btnSm', disabled: page >= maxPage, onClick: () => setPage(page + 1) }, '下一页'),
                h('select', { className: 'htx-input', style: { width: 108 }, value: String(pageSize), title: '每页条数', onChange: (e) => { setPageSize(Number(e.target.value) || 100); setPage(1); } },
                  [50, 100, 200].map((n) => h('option', { key: n, value: String(n) }, `每页 ${n} 条`))))));
    }

    // ---------- 预警 ----------
    function AlertsView() {
      const [form, setForm] = useState({ symbol: '', condition: 'price_above', value: '' });
      const data = useData(() => api('alerts.list'), []);
      const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
      const create = async () => {
        try {
          await api('alerts.create', { symbol: form.symbol.trim(), condition: form.condition, value: Number(form.value) });
          setForm({ symbol: '', condition: 'price_above', value: '' });
          data.reload();
          notifyOk('预警规则已创建');
        } catch (e) { notifyError(e.message); }
      };
      const del = async (id) => {
        if (!window.confirm('确定删除这条预警规则？')) return;
        try { await api('alerts.delete', { id }); data.reload(); notifyOk('已删除'); } catch (e) { notifyError(e.message); }
      };
      const condLabel = { price_above: '价高于', price_below: '价低于', pct_above: '涨幅高于', pct_below: '涨幅低于' };
      const columns = [
        { label: '代码', render: (r) => h('span', { style: { fontWeight: 600 } }, r.symbol) },
        { label: '名称', key: 'name' },
        { label: '条件', render: (r) => `${condLabel[r.condition] || r.condition} ${r.value}` },
        { label: '状态', render: (r) => (r.triggered ? '已触发' : r.enabled ? '监控中' : '停用'), className: (r) => (r.triggered ? 'htx-up' : undefined) },
        { label: '最近触发', render: (r) => (r.lastTriggeredAt ? bjStamp(r.lastTriggeredAt, 16) : '-') },
        { label: '', render: (r) => h('button', { className: 'htx-btn htx-btnSm htx-btnDanger', onClick: () => del(r.id) }, '删除') },
      ];
      const items = data.value?.items || [];
      return h('div', null,
        h('div', { className: 'htx-toolbar' },
          h(Field, { label: '代码' }, h('input', { className: 'htx-input', style: { width: 110 }, placeholder: '600519', value: form.symbol, onChange: set('symbol'), onKeyDown: (e) => e.key === 'Enter' && create() })),
          h(Field, { label: '条件' },
            h('select', { className: 'htx-input', value: form.condition, onChange: set('condition') },
              h('option', { value: 'price_above' }, '价高于'), h('option', { value: 'price_below' }, '价低于'),
              h('option', { value: 'pct_above' }, '涨幅高于'), h('option', { value: 'pct_below' }, '涨幅低于'))),
          h(Field, { label: '阈值' }, h('input', { className: 'htx-input', style: { width: 90 }, placeholder: '1500', value: form.value, onChange: set('value'), onKeyDown: (e) => e.key === 'Enter' && create() })),
          h('button', { className: 'htx-btn htx-btnPrimary', onClick: create }, '创建'),
          h('span', { className: 'htx-meta' }, `共 ${items.length} 条`)),
        data.error ? h(ErrorBox, { error: data.error }) : data.loading ? h(Spinner)
          : !items.length ? h(Empty, { text: '暂无预警规则', hint: '在上方设置条件与阈值即可创建，交易时段自动检查' })
          : h(DataTable, { columns, rows: items, getKey: (r) => r.id }));
    }

    // ---------- API 说明 ----------
    const API_OPS = [
      {
        op: 'version', title: '版本与仓库信息',
        params: [],
        req: `GET /api?op=version

POST /api
{"op":"version"}`,
        res: `{
  "ok": true,
  "value": {
    "name": "@atorber/hitrading",
    "version": "1.1.0",
    "repo": "https://github.com/atorber/dsh-hitrading",
    "docs": "https://atorber.github.io/dsh-hitrading/"
  }
}`,
      },
      {
        op: 'suggest', title: '证券模糊搜索（股票/ETF 名称·拼音·代码）',
        params: [
          ['q', 'string', '是', '关键词：股票名称（茅台）、拼音缩写（gzmt）、代码（600519）或 ETF 名称（沪深300ETF）'],
          ['count', 'number', '否', '最多返回条数，默认 8，上限 10'],
        ],
        req: `GET /api?op=suggest&q=茅台

POST /api
{"op":"suggest","args":{"q":"宁德"}}`,
        res: `{
  "ok": true,
  "value": {
    "items": [
      { "market": "sh", "code": "600519", "name": "贵州茅台", "pinyin": "gzmt" }
    ]
  }
}`,
      },
      {
        op: 'quote', title: '批量实时行情',
        params: [
          ['symbols', 'string[]', '是', 'A股 6 位代码。GET 用逗号分隔，POST 用数组'],
        ],
        req: `# GET
GET /api?op=quote&symbols=600519,000001

# POST
POST /api
{"op":"quote","args":{"symbols":["600519","000001"]}}`,
        res: `{
  "ok": true,
  "value": {
    "quotes": [
      {
        "code": "600519",
        "name": "贵州茅台",
        "price": 1453,
        "prevClose": 1452,
        "open": 1450,
        "high": 1457.72,
        "low": 1436,
        "volume": 42848,        // 手
        "amount": 619953,       // 万元
        "change": 1,
        "pctChange": 0.07,      // %
        "turnover": 0.34,       // 换手率 %
        "pe": 22.11,
        "pb": 6.7,
        "totalMcap": 18163.69,  // 亿元
        "floatMcap": 18163.69,
        "amplitude": 1.5,
        "limitUp": 1597.2,
        "limitDown": 1306.8,
        "time": "20261106161458",
        "source": "tencent"
      }
    ],
    "source": "tencent(+sina)",
    "fetchedAt": "2026-11-06T09:17:44.494Z"
  }
}`,
      },
      {
        op: 'kline', title: '历史 K线',
        params: [
          ['symbol', 'string', '是', '6 位 A股代码'],
          ['period', 'string', '否', 'day（默认）/week/month/m5/m15/m30/m60'],
          ['limit', 'number', '否', '条数 1~1000，默认 60'],
        ],
        req: `GET /api?op=kline&symbol=600519&period=day&limit=5

POST /api
{"op":"kline","args":{"symbol":"600519","period":"day","limit":5}}`,
        res: `{
  "ok": true,
  "value": {
    "symbol": "600519",
    "period": "day",
    "bars": [
      {
        "date": "2026-11-05",
        "open": 1446.7,
        "high": 1466,
        "low": 1430,
        "close": 1452,
        "volume": 4671220     // 股
      }
      // …共 limit 条
    ]
  }
}`,
      },
      {
        op: 'analysis', title: '技术面 + 基本面概览',
        params: [
          ['symbol', 'string', '是', '6 位 A股代码'],
        ],
        req: `GET /api?op=analysis&symbol=600519`,
        res: `{
  "ok": true,
  "value": {
    "symbol": "600519",
    "quote": { "code":"600519", "name":"贵州茅台", "price":1453, "pctChange":0.07, "pe":22.11, "pb":6.7, "totalMcap":18163.69 /* …同 quote */ },
    "indicators": {
      "ma5": 1454.108, "ma10": 1405.322,
      "ma20": 1358.2055, "ma60": 1312.6608,
      "dif": 44.0837, "dea": 31.5278, "hist": 25.1118,
      "macdSignal": "多头",
      "rsi14": 70.55, "rsiSignal": "超买",
      "k": 85.37, "d": 87.32, "j": 81.48, "kdjSignal": "-",
      "close": 1453
    },
    "bars": [ /* 最近 120 根日线 */ ],
    "barCount": 120,
    "at": "2026-11-06T09:17:44.644Z"
  }
}`,
      },
      {
        op: 'screen', title: '全市场排序 / 区间过滤',
        params: [
          ['sort', 'string', '否', 'amount（默认）/changepercent/turnoverratio/mktcap'],
          ['limit', 'number', '否', '1~300，默认 30'],
          ['peMin / peMax', 'number', '否', '市盈率区间（>0）'],
          ['mcapMinYi / mcapMaxYi', 'number', '否', '总市值区间（亿元）'],
          ['pctMin / pctMax', 'number', '否', '涨跌幅区间（%）'],
          ['turnoverMin', 'number', '否', '换手率下限（%）'],
        ],
        req: `GET /api?op=screen&sort=changepercent&pctMin=5&turnoverMin=3&limit=20

POST /api
{"op":"screen","args":{"sort":"changepercent","pctMin":5,"turnoverMin":3,"limit":20}}`,
        res: `{
  "ok": true,
  "value": {
    "rows": [
      {
        "code": "920085",
        "symbol": "bj920085",
        "name": "N森峰",
        "price": 39.25,
        "change": 21.46,
        "pctChange": 120.63,
        "prevClose": 17.79, "open": 45, "high": 49.98, "low": 39.25,
        "volume": 17486703, "amount": 800999638,
        "pe": 22.82, "pb": 3.621,
        "totalMcapYi": 29.83, "floatMcapYi": 7.31,
        "turnover": 93.89424
      }
      // …最多 limit 条
    ],
    "sortLabel": "涨跌幅",
    "count": 20
  }
}`,
      },
      {
        op: 'energy', title: '市场量能（沪深京日成交额 + 指数涨跌）',
        params: [
          ['days', 'number', '否', '统计区间：20（默认）/40/60 个交易日'],
        ],
        req: `GET /api?op=energy&days=20

POST /api
{"op":"energy","args":{"days":20}}`,
        res: `{
  "ok": true,
  "value": {
    "days": 20,
    "stats": {
      "date": "2026-11-09", "total": 14947.2, "delta": -1770.7,
      "ma5": 18139.3, "rangeAvg": 16536, "rangeMax": 21353.2, "rangeMin": 14265.9,
      "pctSh": 0.32, "pctCyb": -0.27, "pctKc": 0.3,
      "vsMa5Pct": -17.6, "status": "缩量"
      // 盘中（最新交易日未收盘）："delta"、"vsMa5Pct" 为 null，"status" 按今日累计较昨日同一时刻评估，
      // 另有 "intraday": true, "asOfText": "10:30", "sameTime": { "asOfText", "latestCum", "prevDate", "prevCum", "diff", "diffPct", "status" }
    },
    "series": [
      { "date": "2026-11-09", "sh": 6825.3, "sz": 8000.8, "bj": 121.1,
        "total": 14947.2, "delta": -1770.7, "ma5": 18139.3,
        "pctSh": 0.32, "pctCyb": -0.27, "pctKc": 0.3 }
      // …按日期升序，最后一条为最新交易日；盘中该条带 "partial": true, "asOfText": "10:30"
    ],
    "notes": { "bj": "北证50成交额（京市口径）", "total": "沪市 + 深市 + 京市" },
    "source": "eastmoney"
  }
}`,
      },
      {
        op: 'energyIntraday', title: '市场分钟量能（近 5 个交易日累计成交额对比）',
        params: [],
        req: `GET /api?op=energyIntraday

POST /api
{"op":"energyIntraday","args":{}}`,
        res: `{
  "ok": true,
  "value": {
    "days": 5,
    "latestDate": "2026-12-10",
    "minutes": [570, 571,
      // …交易分钟：09:30=570 起，跳过午休接 13:01=781，至 15:00=900，共 241 个
    ],
    "series": [
      { "date": "2026-12-10", "isLatest": true, "total": 16787.8, "coveredTo": 240,
        "cum": [88.9, 358.8,
          // …当日开盘起截至该分钟的累计成交额（亿），与 minutes 等长
        ] }
      // …按日期升序，共 5 个交易日；最新交易日盘中 coveredTo 为当前分钟的下标
    ],
    "compare": {
      "asOf": 900, "asOfText": "15:00",
      "latestCum": 16787.8, "prevDate": "2026-12-09", "prevCum": 14313.5,
      "diff": 2474.3, "diffPct": 17.29,
      "prior": [ { "date": "2026-12-09", "cum": 14313.5 } ]
    },
    "notes": [],
    "source": "eastmoney"
  }
}`,
      },
      {
        op: 'weibo', title: '微博监控（Weibo Crawler 本地服务）',
        params: [
          ['action', 'string', '否', 'list 查看（默认）/ extract 提取股票'],
          ['page / pageSize', 'number', '否', '分页，pageSize 1~200'],
          ['userId', 'string', '否', '按博主 user_id 过滤'],
          ['keyword', 'string', '否', '关键词过滤'],
          ['days', 'number', '否', '只看最近 N 天'],
          ['batch', 'number', '否', 'extract 时本次处理条数 1~50，默认 20'],
        ],
        req: `# 列表（需本地 Weibo Crawler：127.0.0.1:15001）
GET /api?op=weibo&pageSize=10
GET /api?op=weibo&keyword=DRAM&days=3

# 提取股票（仅 Harness 内可用：需要模型通道）
POST /api/hitrading
{"op":"weibo.extract","args":{"batch":20}}`,
        res: `// list
{ "ok": true, "value": {
  "items": [{ "id":"5364156417184832", "screenName":"专业证券分析",
              "text":"君正股份：DRAM目前需求仍然旺盛…", "createdAt":"2026-11-11 19:53:34",
              "attitudes":0, "comments":0, "reposts":0,
              "extracted": { "at":"2026-11-11T20:00:00Z",
                             "stocks":[{"code":"300223","name":"君正股份"}] } }],
  "total": 601, "bloggers": [{ "userId":"6067225218", "name":"专业证券分析" }] } }

// extract
{ "ok": true, "value": {
  "processed": 6, "pendingLeft": 190, "withStocks": 3,
  "added":   [{ "code":"600150", "name":"中国船舶" }],
  "updated": [{ "code":"300223", "name":"君正股份" }],
  "message": "已处理 6 条微博，新增 1 只、更新 1 只" } }`,
      },
      {
        op: 'sync', title: '数据同步（S3 备份/恢复）',
        params: [
          ['action', 'string', '是', 'config.get 查看配置 / config.set 保存配置 / test 测试连接 / push 上传备份 / pull 恢复 / rollback 撤销恢复'],
          ['endpoint / bucket / prefix / region', 'string', '否', '连接信息（config.set；prefix 默认 hitrading）'],
          ['accessKeyId / secretAccessKey', 'string', '否', '密钥（config.set；sk 不传沿用旧值，返回时掩码）'],
          ['clear', 'boolean', '否', 'config.set 传 true 清空连接配置'],
          ['apply', 'boolean', '否', 'pull 时传 true 才写入本地（默认预览差异）'],
          ['keepVersions', 'boolean', '否', 'push 时同时上传 history 版本，默认 true'],
        ],
        req: `# 配置（保存后 SecretKey 掩码返回）
POST /api/hitrading
{"op":"sync.config.set","args":{"endpoint":"https://oss.cn-north-3.inspurcloudoss.com","bucket":"xtrader","prefix":"hitrading","region":"cn-north-3","accessKeyId":"AK...","secretAccessKey":"SK..."}}

# 测试连接 / 上传 / 恢复
GET /api?op=sync.test
POST /api/hitrading  {"op":"sync.push","args":{"keepVersions":true}}
POST /api/hitrading  {"op":"sync.pull"}                  // 预览
POST /api/hitrading  {"op":"sync.pull","args":{"apply":true}}  // 写入
POST /api/hitrading  {"op":"sync.rollback"}`,
        res: `// push
{ "ok": true, "value": { "key": "hitrading-data.json",
    "versionKey": "history/hitrading-20261201-1612.json", "bytes": 730,
    "tables": { "watchlist": 370, "positions": 2, "cash": 1, "trades": 34, "daily": 6, "intraday": 138, "alerts": 2, "weibo": 41 } } }

// pull（默认 dryRun）
{ "ok": true, "value": { "dryRun": true, "exportedAt": "2026-12-01T08:12:51.000Z",
    "plan": [{ "table": "watchlist", "remoteCount": 370, "localCount": 371, "toUpdate": 370, "toAdd": 0, "localOnly": 1 }] } }

// pull apply → { "written": {...}, "rollback": true }；rollback → { "note": "已撤销恢复，本地数据回到恢复前快照" }`,
      },
      {
        op: 'powerful', title: '强势股（当日涨幅 > 7%，最近 10 个交易日）',
        params: [
          ['date', 'string', '否', '交易日 YYYY-MM-DD，默认最新交易日；仅支持最近 10 个交易日'],
        ],
        req: `GET /api?op=powerful
GET /api?op=powerful&date=2026-11-06

POST /api
{"op":"powerful","args":{"date":"2026-11-06"}}`,
        res: `{
  "ok": true,
  "value": {
    "pct": 7,
    "date": "2026-11-06",
    "dates": [   // 降序：date 交易日 / count 强势股数 / isLatest
      { "date": "2026-11-09", "count": 130, "isLatest": true },
      { "date": "2026-11-06", "count": 54, "isLatest": false }
      // …共最近 10 个交易日；未扫描的历史日 count=null
    ],
    "items": [
      { "code": "301697", "name": "贝特利", "pct": 20, "close": 36.6,
        "industry": "光伏设备",
        "zt": { "lbc": 3, "fbt": "09:34:06", "fund": 83161641,
                "zbc": 1, "zttj": { "days": 3, "ct": 3 } },   // 涨停池信息，非涨停为 null
        "latestPct": -4.26, "latestPrice": 35.04 }             // 当前实时涨跌
    ],
    "stats": { "count": 54, "ztCount": 32, "maxLbc": 5, "avgPct": 10.2 },
    "note": "历史日期由前复权日K计算（收盘价为前复权口径），已缓存",
    "source": "eastmoney"
  }
}`,
      },
      {
        op: 'limitup', title: '涨停板（按连板梯队分组，最近 10 个交易日）',
        params: [
          ['date', 'string', '否', '交易日 YYYY-MM-DD，默认最新交易日；仅支持最近 10 个交易日'],
        ],
        req: `GET /api?op=limitup
GET /api?op=limitup&date=2026-11-18

POST /api
{"op":"limitup","args":{"date":"2026-11-18"}}`,
        res: `{
  "ok": true,
  "value": {
    "date": "2026-11-18",
    "dates": [
      { "date": "2026-11-18", "count": 41, "isLatest": true },
      { "date": "2026-11-17", "count": 37, "isLatest": false }
      // …共最近 10 个交易日；count 为当日涨停家数
    ],
    "items": [
      { "code": "002685", "name": "华东重机", "price": 7.37, "pct": 10,
        "amountYi": 1.63, "floatMcapYi": 74.26, "totalMcapYi": 74.27,
        "turnover": 2.2, "lbc": 4, "fbt": "09:25:00", "lbt": "09:25:00",
        "fundWan": 53215, "zbc": 0, "industry": "工程机械",
        "zttj": { "days": 4, "ct": 4 } }
    ],
    "groups": [ { "lbc": 1, "label": "首板", "count": 33 },
                { "lbc": 2, "label": "二板", "count": 7 },
                { "lbc": 4, "label": "四板", "count": 1 } ],
    "stats": { "count": 41, "firstCount": 33, "againCount": 8,
               "maxLbc": 4, "maxBoard": "四板", "brokenCount": 19,
               "avgFundWan": 9375, "totalFundYi": 38.44 },
    "note": "涨停池按当前连续涨停板数（lbc）分组，1=首板、2=二板…",
    "source": "eastmoney"
  }
}`,
      },
      {
        op: 'auction', title: '盘前竞价（异动 / 指数 / 涨跌家数 / 竞价量，最近 10 个交易日）',
        params: [
          ['date', 'string', '否', '交易日 YYYY-MM-DD，默认最新交易日；仅支持最近 10 个交易日'],
          ['force', 'boolean', '否', '竞价时段跳过 45s 缓存强制刷新（默认 false）'],
        ],
        req: `GET /api?op=auction
GET /api?op=auction&date=2026-11-20

POST /api
{"op":"auction","args":{"date":"2026-11-20"}}`,
        res: `{
  "ok": true,
  "value": {
    "date": "2026-11-20", "phase": "snapshot",
    "phaseLabel": "已定格 · 2026-11-20 09:25", "clock": "14:32:10",
    "dates": [ { "date": "2026-11-20", "isLatest": true, "hasSnapshot": true } ],
    "indices": [ { "code": "000001", "name": "上证指数", "open": 3288.12, "prevClose": 3276.03, "openPct": 0.37 } ],
    "distribution": [ { "label": "<-10%", "count": 3 }, { "label": "-1~1", "count": 2100 } ],
    "items": [
      { "code": "300476", "name": "胜宏科技", "open": 112.0, "prevClose": 108.22,
        "openPct": 3.49, "volume": 8200, "amount": 91840000,
        "orderRatio": 62.5, "unmatched": 3100, "industry": null, "ts": "20261120092500" }
    ],
    "stats": { "total": 5300, "valid": 5120, "up": 2800, "down": 2100, "flat": 220,
               "limitUp": 18, "limitDown": 6, "high3": 240, "low3": 110,
               "avgPct": 0.42, "medianPct": 0.18, "volumeShou": 860000,
               "amountYi": 128.6, "hasVolume": true },
    "watchlist": [ { "code": "300476", "name": "胜宏科技", "openPct": 3.49, "tag": "大幅高开" } ],
    "compare": { "date": "2026-11-19", "hasStockSnapshot": true,
                 "deltaUp": 310, "deltaLimitUp": 5, "deltaAvgPct": 0.16 },
    "sources": ["腾讯 qt.gtimg.cn（9:25 定格快照）"],
    "note": "9:25 集合竞价定格快照，收盘后不再变化。",
    "capturedAt": "2026-11-20T01:25:02.000Z"
  }
}`,
      },
      {
        op: 'news', title: '快讯 / 公告 / 龙虎榜',
        params: [
          ['type', 'string', '是', 'news 快讯 / announcement 公告 / lhb 龙虎榜'],
          ['symbol', 'string', '否', '公告按代码过滤（announcement 用）'],
          ['count', 'number', '否', '1~50，默认 20'],
        ],
        req: `# 快讯
GET /api?op=news&type=news&count=5

# 个股公告
GET /api?op=news&type=announcement&symbol=600519

# 龙虎榜
GET /api?op=news&type=lhb`,
        res: `// type=news
{
  "ok": true,
  "value": {
    "title": "A股快讯",
    "items": [
      {
        "title": "…新闻标题",
        "summary": "…摘要",
        "showTime": "2026-11-06 17:16:33",
        "code": "202611063924889684"
      }
    ]
  }
}

// type=lhb
{
  "ok": true,
  "value": {
    "title": "龙虎榜",
    "items": [
      {
        "date": "2026-11-06",
        "code": "000603", "name": "盛达资源",
        "close": 26.53, "changeRate": 1.8426,
        "netBuyAmt": 152721281.91,   // 元
        "buyAmt": 532117587.27,
        "sellAmt": 379396305.36,
        "reason": "连续三个交易日内，涨幅偏离值累计达到20%的证券",
        "turnover": 12.0592,
        "title": "000603 盛达资源 净买额 15272 万"
      }
    ]
  }
}

// type=announcement
{ "ok": true, "value": { "title": "600519 公告", "items": [
  { "code":"600519", "name":"贵州茅台", "title":"…公告标题",
    "noticeDate":"2026-11-03 00:00:00", "artCode":"AN2026…" } ] } }`,
      },
      {
        op: 'backtest', title: '策略回测',
        params: [
          ['symbol', 'string', '是', '6 位 A股代码'],
          ['strategy', 'string', '是', 'ma_cross / macd_cross / rsi_reversal'],
          ['limit', 'number', '否', '回看日线根数，默认 250'],
          ['initial', 'number', '否', '初始资金，默认 100000'],
          ['fast / slow', 'number', '否', 'ma_cross 快/慢线周期，默认 5 / 20'],
          ['rsiLow / rsiHigh', 'number', '否', 'rsi_reversal 超卖/超买阈值，默认 30 / 70'],
        ],
        req: `GET /api?op=backtest&symbol=000001&strategy=ma_cross&limit=250&initial=100000

POST /api
{"op":"backtest","args":{"symbol":"000001","strategy":"ma_cross","limit":250,"fast":5,"slow":20}}`,
        res: `{
  "ok": true,
  "value": {
    "symbol": "000001",
    "strategy": "ma_cross",
    "label": "双均线交叉",
    "params": { "fast": 5, "slow": 20 },
    "initial": 100000,
    "final": 101244.14,
    "totalReturnPct": 1.24,
    "annualizedPct": 2.63,
    "maxDrawdownPct": 7.13,
    "sharpe": 0.28,
    "tradeCount": 3,
    "winRate": 66.67,
    "trades": [
      { "buyDate":"2026-06-10", "buyPrice":11.32,
        "sellDate":"2026-06-18", "sellPrice":10.52,
        "shares":8800, "pnl":-7040, "pnlPct":-7.07 }
    ],
    "holdingShares": 8500,
    "equityCurve": [100000, 99800, /* …每根 K线一个权益值 */ ],
    "barCount": 120
  }
}`,
      },
      {
        op: 'watchlist.list / add / remove / setTier / setDomain / setTags', title: '自选股 查 / 增 / 删 / 设关注度 / 设领域 / 设标签',
        params: [
          ['op', 'string', '是', 'list 查询 / add 新增 / remove 删除 / setTier 设置关注度 / setTags 设置标签'],
          ['symbols', 'string[]', '增删改时是', 'A股代码数组；GET 用逗号分隔'],
          ['tier', 'string', '否', '关注度：basic 基础股（默认）/ selected 精选股 / trading 交易股'],
          ['tags', 'string[]', '否', '标签数组（每只≤10个，单个≤12字）：add 随新增写入；setTags 全量替换'],
          ['tier / tag（list 时）', 'string', '否', 'list 按关注度或标签过滤'],
        ],
        req: `# 查询（可按关注度/标签过滤）
GET /api?op=watchlist.list
GET /api?op=watchlist.list&tier=selected
GET /api?op=watchlist.list&tag=白酒

# 新增（默认基础股，可带标签）
POST /api
{"op":"watchlist.add","args":{"symbols":["600519"],"tier":"selected","tags":["白酒","核心资产"]}}

# 改关注度
POST /api
{"op":"watchlist.setTier","args":{"symbols":["600519"],"tier":"trading"}}

# 设置标签（全量替换）
POST /api
{"op":"watchlist.setTags","args":{"symbols":["600519"],"tags":["白酒","龙头"]}}

# 删除
POST /api
{"op":"watchlist.remove","args":{"symbols":["600519"]}}`,
        res: `// watchlist.list
{
  "ok": true,
  "value": {
    "items": [
      {
        "symbol": "600519",
        "name": "贵州茅台",
        "price": 1453,
        "pctChange": 0.07,
        "tier": "selected",
        "tags": ["白酒", "核心资产"],
        "addedAt": "2026-11-06T09:00:41.234Z",
        "pctN": { "1": -1.2, "2": 3.4, "3": 5.6, "4": 7.8, "5": 9.0,
                   "10": 12.3, "15": -4.5, "20": 6.7, "30": 9.9 }
        // T-n = 最新价较 T-(n+1) 收盘的累计涨跌幅（T-1 即近 2 日累计）
      }
    ],
    "tiers": { "basic": "基础股", "selected": "精选股", "trading": "交易股" },
    "counts": { "basic": 0, "selected": 1, "trading": 0 },
    "tagCloud": [ { "tag": "白酒", "count": 1 } ]
  }
}

// add / setTier / setTags（返回受影响项，含实时行情）
{ "ok": true, "value": { "items": [ { "symbol":"600519", "name":"贵州茅台", "tier":"trading", "tags":["白酒"] } ], "added": [...], "existed": [...] } }`,
      },
      {
        op: 'portfolio.buy / sell / setCost / list / trades / daypnl / daypnlRecord / intraday / reset', title: '模拟仓 买卖 / 调成本价 / 查持仓 / 流水 / 每日盈亏 / 盘中趋势 / 重置',
        params: [
          ['op', 'string', '是', 'portfolio.buy / sell / setCost / list / trades / daypnl / daypnlRecord / intraday / reset'],
          ['symbol', 'string', 'buy/sell/setCost 是', '6 位 A股代码或股票名称/拼音（自动查代码；多候选时请改用完整名称或代码）'],
          ['shares', 'number', 'buy/sell 是', '成交股数（正整数）'],
          ['price', 'number', '否', '成交价（元）；留空按实时现价成交'],
          ['costPrice', 'number', 'setCost 是', '新成本价（正数）；调整后累计盈亏 =（现价 − 新成本）× 股数 重算，现金与流水不变'],
          ['count', 'number', '否', 'trades / daypnl 返回条数（默认 30，trades 上限 200，daypnl 上限 500）'],
          ['month', 'string', '否', 'daypnl 按月份筛选（YYYY-MM，如 2026-12）；monthly 仍返回全量按月累计'],
          ['date', 'string', '否', 'intraday 采样日期（YYYY-MM-DD，缺省今天）'],
          ['keepPositions', 'boolean', '否', 'reset 时是否保留现有持仓（默认 false 清空）'],
        ],
        req: `# 查询持仓（含现金账户、实时市值、当日盈亏与累计盈亏）
GET /api?op=portfolio.list

# 买入（支持代码或股票名称；成交价留空 = 实时现价）
POST /api
{"op":"portfolio.buy","args":{"symbol":"600519","shares":100}}
{"op":"portfolio.buy","args":{"symbol":"贵州茅台","shares":100}}
{"op":"portfolio.buy","args":{"symbol":"600519","shares":100,"price":1400}}

# 卖出
POST /api
{"op":"portfolio.sell","args":{"symbol":"600519","shares":50}}

# 调整持仓成本价（累计盈亏按新成本重算，现金与流水不变）
POST /api
{"op":"portfolio.setCost","args":{"symbol":"600519","costPrice":1400}}

# 成交流水
GET /api?op=portfolio.trades&count=20

# 每日盈亏记录（交易日 15:00 后自动记录；最近在前，含 monthly 按月累计）
GET /api?op=portfolio.daypnl&count=30
GET /api?op=portfolio.daypnl&month=2026-12

# 手动记录当日账户盈亏（当日已有记录则覆盖）
POST /api
{"op":"portfolio.daypnlRecord","args":{}}

# 重置模拟仓
POST /api
{"op":"portfolio.reset","args":{}}`,
        res: `// portfolio.buy / portfolio.sell 成交回执
{
  "ok": true,
  "value": {
    "side": "buy", "symbol": "600519", "name": "贵州茅台",
    "price": 1460.21, "shares": 100, "amount": 146021,
    "cash": 1550782,
    "position": { "shares": 100, "costPrice": 1460.21 }
  }
}

// portfolio.setCost
{
  "ok": true,
  "value": {
    "costAdjusted": true, "symbol": "600519", "name": "贵州茅台",
    "shares": 100, "costPrice": 1400, "prevCostPrice": 1460.21
  }
}

// portfolio.list
{
  "ok": true,
  "value": {
    "items": [
      {
        "symbol": "000001", "name": "平安银行", "shares": 100, "prevShares": 0,
        "costPrice": 11.5, "price": 11.81, "pctChange": 2.7,
        "marketValue": 1181, "pnl": 31, "pnlPct": 2.7, "dayPnl": 31, "baseDayPnl": 0, "opDayPnl": 31,
        "dayBought": 100, "dayAvgBuy": 11.5, "daySold": 0, "dayAvgSell": null
      }
    ],
    "totalPnl": 31, "openPnl": 31, "openPnlAnchor": 31, "totalValue": 1181, "totalDayPnl": 31, "totalBaseDayPnl": 0, "totalOpDayPnl": 31, "dayPnlSettled": null,
    "cash": 1708850, "initialCash": 1710000, "totalAssets": 1710031,
    "realizedPnl": -31, "realizedReplay": 0, "netPnl": 31, "lossTotal": -31, "pnlFromAssets": 31, "assetsGap": 0,
    "floatAdj": 31, "quotesOk": true, "quotesReliable": true, "clearedHistory": []
  }
}

// portfolio.trades
{ "ok": true, "value": { "items": [
  { "id":"1763700000000-abc", "time":"2026-11-22T03:00:00.000Z", "side":"buy",
    "symbol":"600519", "name":"贵州茅台", "price":1460.21, "shares":100, "amount":146021 }
] } }

// portfolio.daypnl
{ "ok": true, "value": { "items": [
  { "date":"2026-11-30", "cash": 92539, "totalValue": 1385843, "totalAssets": 1478382,
    "totalPnl": -231618, "totalDayPnl": -186288,
    "maxDayPnl": 8200, "maxDayPnlAt": "10:15", "minDayPnl": -5600, "minDayPnlAt": "09:41", "positions": 3,
    "recordedAt": "2026-11-30T07:01:02.000Z", "source": "auto" }
], "monthly": [
  { "month":"2026-11", "days":1, "pnlDays":1, "totalDayPnl":-186288, "baseDays":0, "totalBaseDayPnl":null,
    "maxDays":1, "totalMaxDayPnl":8200, "baseDays":0, "totalBaseDayPnl":null,
    "opDays":0, "totalOpDayPnl":null, "winDays":0, "lossDays":1, "flatDays":0,
    "bestDay":{"date":"2026-11-30","totalDayPnl":-186288}, "worstDay":{"date":"2026-11-30","totalDayPnl":-186288},
    "endAssets":1478382, "endCash":92539, "firstDate":"2026-11-30", "lastDate":"2026-11-30" }
], "totalDays": 1, "today": "2026-11-30" } }

// portfolio.daypnlRecord（手动记录回执）
{ "ok": true, "value": { "date":"2026-11-30", "totalDayPnl": -186288, "totalAssets": 1478382,
  "maxDayPnl": 8200, "maxDayPnlAt": "10:15", "minDayPnl": -5600, "minDayPnlAt": "09:41",
  "positions": 3, "source": "manual", "overwritten": true, "prevTotalDayPnl": -186300 } }

// portfolio.intraday（盘中每分钟盈亏采样，9:25–15:00）
{ "ok": true, "value": { "date": "2026-11-30", "today": "2026-11-30",
  "items": [ { "date":"2026-11-30", "t":"09:25", "minutes":565, "totalDayPnl":-1200, "totalAssets":1477182, "cash":92539, "positions":3, "stocks":[{"symbol":"600519","name":"贵州茅台","dayPnl":-900},{"symbol":"300750","name":"宁德时代","dayPnl":-300,"closed":true}], "ts":"..." },
             { "date":"2026-11-30", "t":"09:26", "minutes":566, "totalDayPnl":-980,  "...":"..." } ],
  "max": { "t":"10:15", "totalDayPnl": 8200, "minutes": 675 },
  "min": { "t":"09:41", "totalDayPnl": -5600, "minutes": 581 },
  "close": { "date":"2026-11-30", "totalDayPnl": -186288 },
  "last": { "t":"11:28", "totalDayPnl": -3100 }, "sampledAt": "...",
  "water": 18, "waterReliable": true, "drawdown": 11300,
  "indexWater": 42,
  "indexWaters": {
    "hs300": { "key":"hs300", "name":"沪深300", "secid":"1.000300", "water":42, "value":4012.3, "low":3990.1, "high":4042.5, "series":[{"m":570,"w":20}, "..."] },
    "kcb50": { "key":"kcb50", "name":"科创50", "secid":"1.000688", "water":55, "value":1348.2, "low":1320.0, "high":1371.1, "series":[{"m":570,"w":35}, "..."] },
    "cybz":  { "key":"cybz",  "name":"创业板指", "secid":"0.399006", "water":48, "value":2315.4, "low":2285.0, "high":2348.0, "series":[{"m":570,"w":30}, "..."] }
  } } }

// 成本价按摊薄成本：每笔成交后重算 =（累计买入金额 − 累计卖出金额）/ 当前股数（卖出盈利摊低、亏损摊高）。
// dayPnl 按成交订单分段：昨日持仓×(现价−昨收) + 今日买入×(现价−买入价) + 今日卖出×(卖价−昨收)；
// baseDayPnl = (现价 − 昨收) × 昨日持股（若今日不操作时的当日盈亏基准）；
// opDayPnl = dayPnl − baseDayPnl = 今日买入×(现价−买入均价) + 今日卖出×(卖出均价−现价)（今日操作带来的盈亏增量）；
// 当日有成交的 item 额外带 dayBought/daySold/dayAvgBuy/dayAvgSell。
// prevShares = 昨日持股（日初持股 = 当前股数 + 今日卖出 − 今日买入；无成交时与 shares 相同），
// 持仓表「持股」列按「最新/昨日」展示。
// totalDayPnl 为逐持仓口径：各持仓行当日盈亏（昨收/买入价/卖出价分段）求和；
// totalBaseDayPnl = Σ baseDayPnl（昨日持仓不操作时的当日盈亏合计）；
// totalOpDayPnl = totalDayPnl − totalBaseDayPnl = Σ opDayPnl（今日操作相对不操作的盈亏增量合计）；
// 只由股数、当日成交与昨收/现价决定，与现金修正、总资产无关；清仓行同样计入，故不丢已实现盈亏；
// dayPnlSettled 为兼容字段（逐持仓口径下已含在 Σ 内，恒为 null）。
// pnl =（现价 − 成本价）× 股数，为持仓累计盈亏（摊薄口径，含已实现部分）。
// 当日清仓保留「墓碑行」：shares=0 + closedAt，列表继续显示该股并保留当日盈亏与总盈亏
// （总盈亏 = 该持仓周期累计已实现 = 累计卖出金额 − 累计买入金额），持股数显示「已清仓」、
// 市值置空，下一交易日起不再显示；当日再买入自动复活为全新持仓。
// 初始资金 = 171 万 + 迁移建仓部分的成本合计；totalAssets = cash + totalValue。
// 每日盈亏：交易日 15:00 后自动记录当日账户快照（date 唯一，同日手动记录覆盖；
// source auto=收盘自动，manual=手动；记录的是时点快照，供日后复盘每日盈亏曲线）。
// maxDayPnl/minDayPnl 为该日盘中 9:25–15:00 采样 totalDayPnl 的最高/最低值（含记录时点当前值），
// maxDayPnlAt/minDayPnlAt 为对应 HH:mm；旧记录无采样数据时字段缺省，daypnl 的 items 与 monthly 会从 intraday 只读补齐。
// monthly[].maxDays 为有日内最高数据的交易日数，totalMaxDayPnl = Σ 各交易日 maxDayPnl（无数据时 null）；
// 为各日盘中最高盈亏的直接加总，非可实现收益，仅供复盘参考。
// 盘中盈亏（portfolio.intraday）：交易日 9:25–15:00 每分钟自动采样一个点（key=日期:hh:mm），
// 含账户当日盈亏水位 water（0~100%）、waterReliable、drawdown（峰值回撤）及同口径指数对照 indexWaters
// （hs300 沪深300 / kcb50 科创50 / cybz 创业板指，均按截至最后采样时刻的日内高低区间计算并附带 series 分时水位）；
// 每个采样点另带 stocks[{symbol,name,dayPnl,closed?}]：逐持仓个股当日盈亏（与 portfolio.list 的 items 同口径，
// 含当日清仓墓碑行 closed=true，其 dayPnl 仍计入 totalDayPnl；旧采样点无此字段）；
// 前端趋势图标注当日最高/最低采样点、叠加指数水位对比与个股曲线（图例点击显示/隐藏、悬停查看分钟数值）；横轴压缩午休（11:30 与 13:00 同格），交易时段每分钟采样。`,
      },
      {
        op: 'alerts.list / create / delete', title: '预警 查 / 建 / 删',
        params: [
          ['op', 'string', '是', 'alerts.list / alerts.create / alerts.delete'],
          ['symbol', 'string', 'create 是', '6 位 A股代码'],
          ['condition', 'string', 'create 是', 'price_above / price_below / pct_above / pct_below'],
          ['value', 'number', 'create 是', '阈值（价格元 或 涨跌幅%）'],
          ['id', 'string', 'delete 是', 'create 返回的规则 id'],
        ],
        req: `# 查询
GET /api?op=alerts.list

# 创建：600519 价格上破 1500 提醒
POST /api
{"op":"alerts.create","args":{"symbol":"600519","condition":"price_above","value":1500}}

# 删除
POST /api
{"op":"alerts.delete","args":{"id":"83c439f5-94d1-4ceb-a0db-970f1dc71a2b"}}`,
        res: `// alerts.list（触发后 triggered=true）
{
  "ok": true,
  "value": {
    "items": [
      {
        "id": "83c439f5-94d1-4ceb-a0db-970f1dc71a2b",
        "symbol": "600519",
        "name": "贵州茅台",
        "condition": "price_above",
        "value": 1500,
        "enabled": true,
        "createdAt": "2026-11-06T09:17:51.997Z",
        "triggered": false,
        "lastTriggeredAt": null
      }
    ]
  }
}`,
      },
    ];

    function ApiView() {
      const code = (text) => h('pre', { className: 'htx-code' }, h('code', null, text));
      const h2 = (t) => h('h3', { className: 'htx-apiH2' }, t);
      const block = (...children) => h('div', { className: 'htx-apiBlock' }, ...children);
      const ic = (t) => h('code', { className: 'htx-inline' }, t);
      const label = (t) => h('p', { className: 'htx-apiLabel' }, t);

      const paramTable = (params) => h('table', { className: 'htx-apiTable' },
        h('thead', null, h('tr', null,
          h('th', null, '参数'), h('th', null, '类型'), h('th', null, '必填'), h('th', null, '说明'))),
        h('tbody', null, params.map(([name, type, req, desc]) => h('tr', { key: name },
          h('td', null, h('code', { className: 'htx-inline' }, name)),
          h('td', null, type), h('td', null, req), h('td', null, desc)))));

      return h('div', { className: 'htx-api' },
        h2('独立 HTTP 服务'),
        block(h('p', null, h('b', null, '随插件自动启动'), '，默认监听 ', ic('http://127.0.0.1:8099'), '；插件停用即关闭。也可在 Harness 未运行时手动 ', ic('node server.js'), '。任何本机程序均可调用，返回 JSON，与 GUI / Agent 共享同一份 SQLite。')),
        block(h('p', null, '环境变量：', ic('HITRADING_PORT'), '（默认 8099）、', ic('HITRADING_HOST'), '（默认 127.0.0.1）、', ic('HITRADING_TOKEN'), '（可选，设置后需 ', ic('Authorization: Bearer <token>'), '）、', ic('HITRADING_DB'), '（默认 ', ic('~/.dsh/storages/hitrading.db'), '）。')),

        h2('端点与通用返回'),
        block(h('p', null, ic('GET /health'), ' — 健康检查')),
        block(h('p', null, ic('GET /api?op=<op>&<参数>=…'), ' — 查询型调用（参数走 query）')),
        block(h('p', null, ic('POST /api'), ' — 所有调用均可 POST，body 为 ', ic('{"op":"<op>","args":{…}}'))),
        block(h('p', null, '成功：'), ic('{ "ok": true, "value": <结果> }'), '；失败：', ic('{ "ok": false, "error": "<原因>" }'), '（HTTP 400）。'),
        code(`{
  "ok": true,
  "value": { /* 各 op 的结构见下 */ }
}`),

        h2('接口详情'),
        block(h('p', null, '每个接口下列出：请求参数表 → 请求示例 → 响应示例。所有示例均为真实返回结构。')),

        ...API_OPS.map((spec) => h('div', { className: 'htx-apiCard', key: spec.op },
          h('p', { className: 'htx-apiOp' },
            h('code', { className: 'htx-inline' }, spec.op),
            h('span', { className: 'htx-apiDesc' }, spec.title)),
          label('请求参数'),
          paramTable(spec.params),
          label('请求示例'),
          code(spec.req),
          label('响应示例'),
          code(spec.res))),

        h2('Python 示例'),
        code(`import requests
B = "http://127.0.0.1:8099"

# 行情 / K线 / 选股
requests.get(f"{B}/api", params={"op":"quote","symbols":"600519,000001"}).json()["value"]["quotes"]
requests.get(f"{B}/api", params={"op":"kline","symbol":"600519","period":"day","limit":60}).json()["value"]["bars"]
requests.get(f"{B}/api", params={"op":"screen","sort":"changepercent","pctMin":5}).json()["value"]["rows"]

# 自选（与 GUI 共享）
requests.post(f"{B}/api", json={"op":"watchlist.add","args":{"symbols":["600519"]}})
requests.get(f"{B}/api", params={"op":"watchlist.list"}).json()["value"]["items"]`),

        h2('curl 示例'),
        code(`curl "http://127.0.0.1:8099/api?op=quote&symbols=600519,000001"
curl -X POST http://127.0.0.1:8099/api \\
  -H "Content-Type: application/json" \\
  -d '{"op":"backtest","args":{"symbol":"600519","strategy":"ma_cross","limit":250}}'`),
      );
    }

    // ---------- Agent 技能 ----------
    const SKILLS = [
      {
        tool: 'hitrading_quote', desc: '批量实时行情（现价/涨跌幅/PE/PB/市值/换手）',
        prompts: ['查一下 600519 和 000001 的行情', '看看宁德时代 300750 现在多少钱'],
      },
      {
        tool: 'hitrading_kline', desc: '历史 K线（日/周/月/分钟）',
        prompts: ['看 600519 最近 60 根日K', '拉一下 300750 的周线'],
      },
      {
        tool: 'hitrading_analysis', desc: '个股技术面（MA/MACD/RSI/KDJ）+ 估值概览',
        prompts: ['分析一下 600519', '600519 现在的 MACD 和 RSI 怎么样'],
      },
      {
        tool: 'hitrading_screen', desc: '全市场排序 + 区间过滤选股',
        prompts: ['筛选涨跌幅超 5% 且换手率超 3% 的股票', '找市盈率低于 20、市值 100 亿以上的票'],
      },
      {
        tool: 'hitrading_market_energy', desc: '沪深京三市日成交额与量能状态（盘中按昨日同期评估）',
        prompts: ['今天市场是放量还是缩量？', '看看最近 40 个交易日沪深京成交额趋势', '今天到现在为止的成交额，比昨天同期多还是少？'],
      },
      {
        tool: 'hitrading_powerful', desc: '强势股：按交易日看当日涨幅>7%的股票（涨停/连板/行业）',
        prompts: ['今天有哪些强势股？', '看看 11 月 6 日的强势股都是哪些，连板高度如何'],
      },
      {
        tool: 'hitrading_limitup', desc: '涨停板：按连板梯队（首板/二板/三板…）列出当日涨停股',
        prompts: ['今天涨停板有哪些票？首板和连板各多少', '看看 11 月 18 日的最高连板是几板'],
      },
      {
        tool: 'hitrading_auction', desc: '盘前竞价：竞价异动、四大指数竞价、涨跌家数分布、竞价量与委比、自选提示',
        prompts: ['今天集合竞价有哪些大幅高开的股票？', '看看今天竞价涨停和砸盘的股票', '对比一下今天和昨天竞价的高开家数'],
      },
      {
        tool: 'hitrading_watchlist', desc: '自选股增删查（与面板共享）',
        prompts: ['把 600519 加入自选', '看看我的自选股现在什么情况'],
      },
      {
        tool: 'hitrading_portfolio', desc: '模拟仓买卖、调成本价、持仓盈亏与每日盈亏记录（纯本地记账，不接券商）',
        prompts: ['模拟买入 600519 100股', '卖掉一半 603986', '把 603986 的成本价调成 700', '看看模拟仓的当日盈亏和成交流水', '记录一下今天的模拟仓盈亏', '看看最近每天模拟仓赚了还是亏了'],
      },
      {
        tool: 'hitrading_weibo', desc: '微博监控 + 提取股票（模型解析后写入自选）',
        prompts: ['看看微博上有什么新消息', '把微博里提到的股票提取出来加到自选'],
      },
      {
        tool: 'hitrading_sync', desc: '数据同步（S3）：备份/恢复自选、模拟仓、预警到任意 S3 兼容存储',
        prompts: ['帮我配置 S3 同步，地址 https://oss.cn-north-3.inspurcloudoss.com 桶 xtrader', '上传一次数据备份', '看看云端备份是什么时候的', '从云端恢复数据'],
      },
      {
        tool: 'hitrading_news', desc: '快讯 / 个股公告 / 龙虎榜',
        prompts: ['看看今日龙虎榜', '600519 最近有什么公告'],
      },
      {
        tool: 'hitrading_backtest', desc: '内置策略回测（双均线/MACD/RSI）',
        prompts: ['回测 600519 双均线策略', '用 MACD 策略回测一下 000001 近一年'],
      },
      {
        tool: 'hitrading_alert', desc: '价格/涨跌幅预警规则',
        prompts: ['设置 600519 价格上破 1500 时提醒', '看看我设了哪些预警'],
      },
    ];

    // ---------- 试用：新开会话并预填提示词 ----------
    /** apply 时注入的客户端 ctx，供面板里的「试用」触发导航。 */
    let appCtx = null;

    function SkillsView() {
      const [copied, setCopied] = useState('');
      const doc = useData(() => api('skill.doc'), []);
      const h2 = (t) => h('h3', { className: 'htx-apiH2' }, t);
      const block = (...c) => h('div', { className: 'htx-apiBlock' }, ...c);
      const ic = (t) => h('code', { className: 'htx-inline' }, t);
      const copy = async (text, tag) => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(tag ?? text);
          window.setTimeout(() => setCopied(''), 1500);
        } catch { /* 剪贴板不可用时静默 */ }
      };
      const tryPrompt = async (p) => {
        const c = appCtx;
        const get = (n) => (c && typeof c.get === 'function' ? c.get(n) : undefined);
        const uiWorkspace = get('uiWorkspace');
        const workspaces = get('workspaces');
        const sessions = get('sessions');
        const conversation = get('conversation');
        const sleep = (ms) => new Promise((r) => window.setTimeout(r, ms));
        let workspaceId;
        try {
          if (!uiWorkspace || !workspaces || !sessions) throw new Error('客户端服务未就绪');
          const items = workspaces.list.getSnapshot().items || [];
          if (!items.length) throw new Error('还没有工作区');
          // 优先选「已有空白会话」的工作区，便于复用而不是每次新建
          workspaceId = items[0].workspaceId;
          try {
            const s = sessions.list.getSnapshot();
            const blank = (s.ids || []).find((id) => s.byId[id] && s.byId[id].blank);
            const hit = blank ? items.find((w) => w.sessionIds.includes(blank)) : undefined;
            if (hit) workspaceId = hit.workspaceId;
          } catch { /* ignore */ }

          // 首选：connect（复用空白或新建）→ 打开 → 等 binding → 写入草稿
          if (typeof uiWorkspace.connectWorkspace === 'function' && conversation && conversation.input) {
            const sessionId = await uiWorkspace.connectWorkspace(workspaceId, {});
            uiWorkspace.openSession(sessionId);
            for (let i = 0; i < 40; i++) {
              const binding = typeof sessions.binding === 'function' ? sessions.binding(sessionId) : undefined;
              if (binding) {
                const result = conversation.input.requestDraftInitialization(binding, { prompt: p, clearPreviousDraft: true });
                if (result === 'applied') return;
                throw new Error('草稿初始化被拒（' + result + '）');
              }
              await sleep(50);
            }
            throw new Error('会话未就绪');
          }

          // 次选：官方 startSession（显式工作区）
          uiWorkspace.startSession(workspaceId, { prompt: p, clearPreviousDraft: true });
          return;
        } catch (e) {
          // 最后再试一次 startSession，仍失败则复制并提示
          try {
            if (uiWorkspace && workspaceId && typeof uiWorkspace.startSession === 'function') {
              uiWorkspace.startSession(workspaceId, { prompt: p, clearPreviousDraft: true });
              return;
            }
          } catch { /* ignore */ }
          const msg = e && e.message ? e.message : String(e);
          notifyWarn('试用失败：' + msg + '（已复制提示词）');
          copy(p);
        }
      };
      const download = () => {
        try {
          const text = doc.value?.content || '';
          const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'SKILL.md';
          a.click();
          URL.revokeObjectURL(a.href);
        } catch (e) { window.alert('下载失败：' + e.message); }
      };
      const fetchCmd = `curl -o <技能目录>/hitrading/SKILL.md http://127.0.0.1:8099/skill.md`;
      const agentPrompt = `请把 http://127.0.0.1:8099/skill.md 安装到你的 skills 目录（例如 ~/.agents/skills/hitrading/SKILL.md），然后按其中的说明使用 A股能力。`;

      return h('div', { className: 'htx-api' },
        h2('在对话里用'),
        h('div', { className: 'htx-skillIntro' },
          '在对话框里直接说下面任意一句，Agent 会自动调用对应的 HiTrading 工具并返回结果。',
          '也可以切到「自选 / 选股 / 模拟仓 / 回测 / 快讯 / 公告 / 微博 / 龙虎榜 / 预警」Tab 直接点选操作——两者读写的是同一份数据。'),
        h('div', { className: 'htx-skillGrid' }, SKILLS.map((s) => h('div', { className: 'htx-skillCard', key: s.tool },
          h('p', { className: 'htx-skillName' }, s.tool),
          h('p', { className: 'htx-skillDesc' }, s.desc),
          ...s.prompts.map((p) => h('div', { className: 'htx-prompt', key: p },
            h('span', null, p),
            h('span', { style: { display: 'flex', gap: 8, flexShrink: 0 } },
              h('button', { className: 'htx-copy', onClick: () => copy(p) }, copied === p ? '已复制' : '复制'),
              h('button', { className: 'htx-copy', onClick: () => tryPrompt(p) }, '试用'))),
        )))),
        h('div', { className: 'htx-callout', style: { marginTop: 14 } },
          '结果仅供研究参考，不构成投资建议；数据来自公开免费接口，可能存在延迟或误差。'),

        h2('给其他 Agent 用'),
        block(h('p', null, '技能就是一份 ', ic('SKILL.md'), '：先启动服务（', ic('node server.js'), '），再把它放进目标 Agent 的技能目录，安装交给 Agent 自己完成。')),
        block(h('p', null, '通用命令（把 ', ic('<技能目录>'), ' 换成你的）：')),
        block(h('pre', { className: 'htx-code' }, h('code', null, fetchCmd),
          h('button', { className: 'htx-copy', style: { marginTop: 6 }, onClick: () => copy(fetchCmd, 'fetch') }, copied === 'fetch' ? '已复制' : '复制命令'))),
        block(h('p', null, '更省事：把下面这句话直接发给目标 Agent，它自己会装 ——')),
        block(h('pre', { className: 'htx-code' }, h('code', null, agentPrompt),
          h('button', { className: 'htx-copy', style: { marginTop: 6 }, onClick: () => copy(agentPrompt, 'prompt') }, copied === 'prompt' ? '已复制' : '复制'))),
        block(h('p', null, '常见技能目录：', ic('~/.agents/skills'), '、', ic('~/.claude/skills'), '、', ic('~/.cursor/skills'), '（按你用的 Agent 选一个即可）。')),

        h2('技能文档（SKILL.md）'),
        h('div', { className: 'htx-docHead' },
          block(h('p', null, doc.loading ? '加载中…' : doc.error ? `读取失败：${doc.error}` : '以下内容与安装后的 SKILL.md 完全一致，含全部接口、示例与任务配方。')),
          h('div', { style: { display: 'flex', gap: 8 } },
            h('button', { className: 'htx-btn', onClick: () => copy(doc.value?.content || '', 'doc') }, copied === 'doc' ? '已复制' : '复制全文'),
            h('button', { className: 'htx-btn htx-btnPrimary', onClick: download }, '下载 SKILL.md'))),
        doc.error ? null : h('pre', { className: 'htx-code htx-skillDoc' }, h('code', null, doc.value?.content || '')),

        h2('HTTP 读写要点'),
        block(h('p', null, '读：', ic('GET /api?op=quote&symbols=600519'), '、', ic('GET /api?op=screen&pctMin=5'), ' 等。')),
        block(h('p', null, '写：', ic('POST /api'), '，body ', ic('{"op":"watchlist.add","args":{"symbols":["600519"]}}'), '。')),
        block(h('p', null, '写入会立即影响面板与 Harness 内 Agent 看到的数据（共享同一份 SQLite）；执行前应确认用户意图。')),

        h2('安全提示'),
        block(h('p', null, '服务默认只监听 ', ic('127.0.0.1'), '，仅本机可访问。若设置了 ', ic('HITRADING_TOKEN'), '，所有请求需带 ', ic('Authorization: Bearer <token>'), '。')),
      );
    }

    // ---------- 使用说明 ----------
    function GuideView() {
      const h2 = (t) => h('h3', { className: 'htx-apiH2' }, t);
      const block = (...c) => h('div', { className: 'htx-apiBlock' }, ...c);
      const ic = (t) => h('code', { className: 'htx-inline' }, t);
      const code = (t) => h('pre', { className: 'htx-code' }, h('code', null, t));
      const tabs = [
        ['自选', '加自选、看实时行情表；点个股代码看 K线图 + 指标详情'],
        ['量能', '分钟量能同期对比 + 沪深京三市日成交额趋势（柱 + MA5）：区间 20/40/60 日、实时量能与情绪仪表、指数涨跌与明细表'],
        ['强势股', '按交易日看当日涨幅 > 7% 的股票：左侧日期导航切换，含涨停连板、首封时间、行业与最新涨跌'],
        ['涨停板', '按连板梯队（首板/二板/三板…）列出当日涨停股：封单、炸板、封板时间、行业，左侧日期导航与涨停家数'],
        ['盘前竞价', '9:15–9:25 集合竞价：实时异动、四大指数竞价、11 档涨跌家数、竞价量/委比、自选竞价提示；9:25 自动定格快照，支持最近 10 个交易日复盘'],
        ['龙虎榜', '每日龙虎榜：资金摘要、多空分歧榜、上榜原因与净买额排序'],
        ['快讯', 'A股 7×24 快讯：监管/宏观/行情分类标记、监管动态提醒、只看自选'],
        ['公告', '个股公告：类型分类（业绩/激励/并购/增减持/分红/融资/治理）、按代码查询、一键加自选'],
        ['微博', '微博监控（本地 Weibo Crawler）：博主筛选、互动数、已提取标记，支持「提取股票」写入自选'],
        ['数据同步', 'S3 备份/恢复：把自选、模拟仓、预警同步到任意 S3 兼容存储（latest + history 版本），支持跨设备恢复与撤销'],
        ['模拟仓', '带 171 万现金账户的模拟交易：买入/卖出按实时现价成交（可指定价格），成本价按成交订单摊薄重算（支持手动调整），当日盈亏按逐持仓口径计算（股数+当日成交+昨收/现价分段求和，与现金修正无关，清仓不丢已实现盈亏）；盘中 9:25–15:00 每分钟自动采样并实时显示当日盈亏趋势图（标注最高/最低），每日盈亏记录交易日 15:00 后自动落库（可手动记录/覆盖）'],
        ['选股', '按涨跌幅/成交额/换手/市值排序，叠加市盈率、市值、涨幅、换手区间过滤'],
        ['回测', '双均线/MACD/RSI 策略回测，出权益曲线、收益、回撤、夏普、胜率'],
        ['预警', '设置价格/涨跌幅阈值，交易时段由定时器检查并标记「已触发」'],
        ['Agent 技能', '14 个工具的可复制提示词示例——照抄到对话框即可'],
        ['API', '独立 HTTP 服务的完整接口文档（参数表 + 请求/响应示例）'],
      ];
      return h('div', { className: 'htx-api' },
        h2('HiTrading 是什么'),
        block(h('p', null, '一个运行在 DeepSeek Harness 内的 A股研究助手：**15 个 Agent 工具 + 一个可交互控制台**。数据存在本机 SQLite；模拟仓只在本地记账，不连接券商、不真实下单。')),

        h2('三种用法'),
        block(h('p', null, h('b', null, '① 控制台：'), '点左侧栏 HiTrading 图标，用下面这些 Tab 直接点击操作。')),
        block(h('p', null, h('b', null, '② 对话：'), '在聊天框直接说需求（示例见「Agent 技能」Tab），Agent 会自动调用对应工具并返回结果。')),
        block(h('p', null, h('b', null, '③ 外部程序：'), '随插件自动启动（', ic('127.0.0.1:8099'), '），无需手动；用 HTTP API 接入，适合 Python / R 量化脚本（见「API」Tab）。')),

        h2('Tab 速览'),
        h('table', { className: 'htx-apiTable' },
          h('thead', null, h('tr', null, h('th', null, 'Tab'), h('th', null, '作用'))),
          h('tbody', null, tabs.map(([t, d]) => h('tr', { key: t },
            h('td', null, h('b', null, t)), h('td', null, d))))),

        h2('数据与存储'),
        block(h('p', null, '自选 / 模拟仓 / 预警存在 ', ic('~/.dsh/storages/hitrading.db'), '（SQLite，WAL 模式）。')),
        block(h('p', null, '控制台、Agent 工具、外部 HTTP 服务，', h('b', null, '读写的都是同一份'), '，任意一处修改其余两处立即可见。')),
        block(h('p', null, '行情 / K线 / 资讯不落盘：实时从公开接口拉取并做短时内存缓存，避免限流。')),
        block(h('p', null, '每小时自动快照一份到 ', ic('hitrading.db.bak'), '；误删/误改可用它恢复（把 .bak 复制回 .db 即可）。')),

        h2('数据来源'),
        block(h('p', null, '行情：腾讯（主）+ 新浪（兜底）；K线与全市场列表：新浪；量能（指数日成交额）：东方财富；资讯 / 公告 / 龙虎榜：东方财富。')),
        block(h('p', null, '均为公开免费接口，', h('b', null, '可能存在延迟或误差'), '，不保证实时性与准确性。')),

        h2('启动独立 API 服务'),
        code(`cd /Users/luyuchao/Documents/workgo/hitrading
node server.js          # 默认 http://127.0.0.1:8099
# 可选：HITRADING_PORT / HITRADING_TOKEN / HITRADING_DB`),

        h2('风险提示'),
        h('div', { className: 'htx-callout', style: { marginTop: 4 } },
          '所有行情、指标、选股与回测结果仅供研究参考，', h('b', null, '不构成任何投资建议'), '。投资有风险，请自行核实并独立决策。'),
      );
    }

    // ---------- 数据同步 ----------
    function SyncView() {
      const h2 = (t) => h('h3', { className: 'htx-apiH2' }, t);
      const info = useData(() => api('sync.config.get'), []);
      const [form, setForm] = useState(null); // 延迟到 info 到达后初始化（避免掩码回传清空 sk）
      const [busy, setBusy] = useState(null);
      const [result, setResult] = useState(null); // { kind:'ok'|'err', text }
      const cfg = info.value?.config;
      useEffect(() => {
        if (info.value && !form) setForm({ endpoint: cfg?.endpoint || '', bucket: cfg?.bucket || '', prefix: cfg?.prefix || 'hitrading', region: cfg?.region || '', accessKeyId: cfg?.accessKeyId || '', secretAccessKey: '' });
      }, [info.value, form]); // eslint-disable-line react-hooks/exhaustive-deps
      const setF = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
      const act = async (name, run) => {
        setBusy(name); setResult(null);
        try { setResult({ kind: 'ok', text: await run() }); }
        catch (e) { setResult({ kind: 'err', text: e.message }); }
        finally { setBusy(null); }
      };
      const save = () => act('save', async () => {
        const r = await api('sync.config.set', form);
        info.reload();
        return '已保存连接配置' + (r.config?.secretAccessKey?.includes('****') ? '（SecretKey 沿用旧值）' : '');
      });
      const test = () => act('test', async () => {
        const r = await api('sync.test', form?.endpoint ? { config: form } : {});
        return `连接成功：bucket=${r.bucket}${r.note ? ' · ' + r.note : ''}`;
      });
      const push = () => act('push', async () => {
        const r = await api('sync.push', { keepVersions: true });
        const rows = Object.entries(r.tables || {}).filter(([, n]) => n > 0).map(([t, n]) => `${t}×${n}`).join('、') || '无数据';
        return `上传完成：${(r.bytes / 1024).toFixed(1)} KB → ${r.key}${r.versionKey ? '（版本 ' + r.versionKey + '）' : ''}｜${rows}`;
      });
      const pull = (apply) => act(apply ? 'apply' : 'dry', async () => {
        const r = await api('sync.pull', apply ? { apply: true } : {});
        if (r.dryRun) {
          const lines = (r.plan || []).map((p) => `${p.table}: 云端 ${p.remoteCount} · 本地 ${p.localCount} · 覆盖更新 ${p.toUpdate} · 新增 ${p.toAdd} · 本地独有保留 ${p.localOnly}`).join('\n');
          return `【预览】云端备份导出于 ${bjStamp(r.exportedAt) || '-'}\n${lines}\n\n确认后点「恢复（写入）」执行；写入前会自动快照本地数据。`;
        }
        const rows = Object.entries(r.written || {}).filter(([, n]) => n > 0).map(([t, n]) => `${t}×${n}`).join('、') || '无数据';
        return `恢复完成（合并式：云端同名条目覆盖本地，本地独有条目保留）：${rows}\n如需撤销，点「撤销恢复」。`;
      });
      const rollback = () => act('rollback', async () => {
        const r = await api('sync.rollback', {});
        return r.note || '已撤销';
      });
      const inp = (label, key, opts = {}) => h('label', { className: 'htx-syncField', key },
        h('span', null, label),
        h('input', { className: 'htx-input', type: opts.pw ? 'password' : 'text', value: form?.[key] ?? '', placeholder: opts.ph || '', disabled: busy != null, onChange: setF(key) }));
      const btn = (label, onClick, name, accent = false) => h('button', {
        className: 'htx-btn htx-btnSm' + (accent ? ' htx-btnAccent' : ''), disabled: busy != null || !form, onClick,
      }, busy === name ? '…' : label);
      return h('div', { className: 'htx-sync' },
        h2('数据同步（S3）'),
        h('p', { className: 'htx-chartNote' }, '把自选 / 模拟仓 / 预警 / 微博标记等业务数据备份到任意 S3 兼容存储（AWS S3、阿里云 OSS、腾讯云 COS、浪潮云 OSS、MinIO、R2…），支持跨设备恢复。上传两份：覆盖式 latest（<prefix>/hitrading-data.json）+ 按次版本（<prefix>/history/…）。AWS SigV4 签名，零第三方依赖。'),
        h('div', { className: 'htx-syncForm' },
          cfg == null && (info.loading || info.refreshing) ? h('p', null, '加载中…') : null,
          form && [
            inp('Endpoint', 'endpoint', { ph: 'https://oss.cn-north-3.inspurcloudoss.com 或 https://s3.us-east-1.amazonaws.com' }),
            inp('Bucket', 'bucket', { ph: '桶名' }),
            inp('路径前缀 Prefix', 'prefix', { ph: 'hitrading' }),
            inp('Region', 'region', { ph: 'cn-north-3（AWS 可留 us-east-1）' }),
            inp('AccessKey', 'accessKeyId'),
            inp('SecretKey（留空沿用已保存的）', 'secretAccessKey', { pw: true }),
            h('div', { className: 'htx-syncBtns', key: 'btns' },
              btn('保存配置', save, 'save'),
              btn('测试连接', test, 'test'),
              btn('上传备份', push, 'push', true),
              btn('恢复预览', () => pull(false), 'dry'),
              btn('恢复（写入）', () => pull(true), 'apply'),
              btn('撤销恢复', rollback, 'rollback')),
          ]),
        result && h('pre', { className: 'htx-syncResult ' + (result.kind === 'err' ? 'htx-syncErr' : '') }, result.text),
        cfg && h('div', { className: 'htx-syncState' },
          h('p', null, '当前配置：', h('b', null, cfg.endpoint), ' / ', h('b', null, cfg.bucket), '（prefix ', cfg.prefix, '，region ', cfg.region || '默认', '）'),
          info.value?.lastPush && h('p', null, '上次上传：', bjStamp(info.value.lastPush.at) || '-', ' · ', (info.value.lastPush.bytes / 1024).toFixed(1), ' KB · ', info.value.lastPush.key),
          info.value?.lastPull && h('p', null, '上次恢复：', bjStamp(info.value.lastPull.at) || '-', ' · 云端导出于 ', bjStamp(info.value.lastPull.restoredFrom) || '-')),
        h('div', { className: 'htx-callout', style: { marginTop: 12 } },
          '同步范围：自选、模拟仓（持仓/现金/流水/每日/盘中）、预警、微博提取标记；缓存类表（盘前竞价、强势股缓存）默认不同步。恢复为', h('b', null, '合并式'), '：云端同名条目覆盖本地，本地独有条目保留；写入前自动快照本地数据，可「撤销恢复」。SecretKey 仅存本机（~/.dsh/storages/hitrading.db 的 sync 表），不会同步上云。'),
      );
    }

    // ---------- App ----------
    const TABS = [
      { id: 'portfolio', label: '模拟仓', group: 'work', render: () => h(PortfolioView) },
      { id: 'market', label: '自选', group: 'work', render: () => h(MarketView) },
      { id: 'energy', label: '量能', group: 'work', render: () => h(EnergyView) },
      { id: 'powerful', label: '强势股', group: 'work', render: () => h(PowerfulView) },
      { id: 'limitup', label: '涨停板', group: 'work', render: () => h(LimitUpView) },
      { id: 'auction', label: '盘前竞价', group: 'work', render: () => h(AuctionView) },
      { id: 'lhb', label: '龙虎榜', group: 'work', render: () => h(LhbView) },
      { id: 'news', label: '快讯', group: 'work', render: () => h(NewsFlashView) },
      { id: 'announcement', label: '公告', group: 'work', render: () => h(AnnouncementView) },
      { id: 'weibo', label: '微博', group: 'work', render: () => h(WeiboView) },
      { id: 'screen', label: '选股', group: 'work', render: () => h(ScreenView) },
      { id: 'backtest', label: '回测', group: 'work', render: () => h(BacktestView) },
      { id: 'alerts', label: '预警', group: 'work', render: () => h(AlertsView) },
      { id: 'sync', label: '数据同步', group: 'work', render: () => h(SyncView) },
      { id: 'skills', label: 'Agent 技能', group: 'ref', render: () => h(SkillsView) },
      { id: 'api', label: 'API', group: 'ref', render: () => h(ApiView) },
      { id: 'guide', label: '使用说明', group: 'ref', render: () => h(GuideView) },
    ];

    /** 服务状态灯 + 启动/停止/重启（面板头部常驻）。 */
    function ServiceBar() {
      const [st, setSt] = useState(null);
      const [busy, setBusy] = useState('');
      const [msg, setMsg] = useState('');

      const load = useCallback(async () => {
        try {
          setSt(await api('service.status'));
        } catch (e) {
          setSt({ running: false, error: e.message });
        }
      }, []);

      useEffect(() => {
        load();
        const timer = window.setInterval(load, 5000);
        return () => window.clearInterval(timer);
      }, [load]);

      const act = async (name) => {
        setBusy(name);
        setMsg('');
        try {
          const v = await api('service.' + name);
          if (v && v.message) {
            setMsg(v.message);
            window.setTimeout(() => setMsg(''), 2500);
          }
        } catch (e) {
          setMsg('操作失败：' + e.message);
        }
        await load();
        setBusy('');
      };

      const running = !!(st && st.running);
      const port = st && st.port ? st.port : 8099;
      const tone = st == null ? 'unknown' : running ? 'up' : 'down';
      const label = st == null ? '检测中…' : running ? `服务 :${port} 运行中` : `服务 :${port} 已停止`;

      return h('div', { className: 'htx-svc' },
        st && st.version ? h('span', { className: 'htx-ver', title: `HiTrading ${st.version}` }, `v${st.version}`) : null,
        h('span', { className: `htx-dot htx-dot-${tone}`, 'aria-hidden': true }),
        h('span', { className: 'htx-svcLabel', title: st && st.pid ? `pid ${st.pid}` : '' }, label),
        msg ? h('span', { className: 'htx-svcMsg' }, msg) : null,
        h('span', { className: 'htx-svcBtns' },
          h('button', { className: 'htx-svcBtn', disabled: !!busy || running, onClick: () => act('start') }, busy === 'start' ? '…' : '启动'),
          h('button', { className: 'htx-svcBtn', disabled: !!busy || !running, onClick: () => act('stop') }, busy === 'stop' ? '…' : '停止'),
          h('button', { className: 'htx-svcBtn', disabled: !!busy, onClick: () => act('restart') }, busy === 'restart' ? '…' : '重启')),
      );
    }

    function Console() {
      const [tab, setTab] = useState(TABS[0].id);
      const active = TABS.find((t) => t.id === tab);
      const workTabs = TABS.filter((t) => t.group === 'work');
      const refTabs = TABS.filter((t) => t.group === 'ref');
      const tabBtn = (t) => h('button', {
        key: t.id,
        className: t.group === 'ref' ? 'htx-tab htx-tabRef' : 'htx-tab',
        'aria-selected': tab === t.id,
        onClick: () => setTab(t.id),
      }, t.label);
      return h('section', { className: 'htx-page', 'aria-label': 'HiTrading', 'data-plugin-panel': PANEL_ID },
        h('style', { key: 'style' }, CSS),
        h('header', { className: 'htx-head' },
          h('h1', { className: 'htx-title' }, 'HiTrading'),
          h('span', { className: 'htx-sub' }, '选赛道，做减法，精选股'),
          h(ServiceBar)),
        h('nav', { className: 'htx-tabs', 'aria-label': '导航' },
          workTabs.map(tabBtn),
          h('span', { className: 'htx-tabsGap' }),
          h('span', { className: 'htx-tabsRule', 'aria-hidden': true }),
          refTabs.map(tabBtn)),
        h('div', { className: 'htx-body' },
          h(ToastHost),
          active.render()));
    }
    function Glyph(props) {
      return h('svg', { width: props.size || 18, height: props.size || 18, viewBox: '0 0 64 64', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
        h('path', { d: 'M12 46 L30 32 L44 20 L54 12', stroke: 'currentColor', strokeWidth: 4, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' }),
        h('g', null,
          h('line', { x1: 22, y1: 26, x2: 22, y2: 48, stroke: '#e63946', strokeWidth: 2 }),
          h('line', { x1: 32, y1: 18, x2: 32, y2: 40, stroke: '#e63946', strokeWidth: 2 }),
          h('line', { x1: 42, y1: 10, x2: 42, y2: 32, stroke: '#e63946', strokeWidth: 2 }),
          h('rect', { x: 18, y: 30, width: 8, height: 11, rx: 1, fill: '#e63946' }),
          h('rect', { x: 28, y: 22, width: 8, height: 13, rx: 1, fill: '#e63946' }),
          h('rect', { x: 38, y: 14, width: 8, height: 11, rx: 1, fill: '#e63946' })));
    }

    function apply(ctx) {
      appCtx = ctx;

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL_ID, order: 21, locale: NS, label: () => 'HiTrading',
      }, Glyph));

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: PANEL_ID, locale: NS,
      }, Console));
    }

    return { inject: ['slots', 'locale', 'uiWorkspace', 'layout'], apply };
  },
});
