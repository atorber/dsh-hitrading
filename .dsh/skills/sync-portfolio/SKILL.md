---
name: sync-portfolio
description: >-
  把券商 App 持仓截图与 HiTrading 模拟仓对齐。用户附持仓截图并说「同步持仓」时使用：
  逐行提取代码/股数/成本价，先 dryRun 预览按摊薄成本反算出的补买卖动作，
  核对后执行，补齐成交流水与现金，使模拟仓股数/成本与截图一致。
whenToUse: >-
  用户说「同步持仓」「对齐实盘」「按截图调持仓」并给出持仓截图或持仓文本数据时；
  也用于把券商实际持仓的股数、成本价、已清仓盈亏对齐到 HiTrading 模拟仓。
metadata:
  author: hitrading
  version: 1.0.0
---

# 同步持仓（券商截图 → HiTrading 模拟仓）

把「截图 → 对比 → 反算交易 → 补齐流水」做成固定流程。**只操作本地模拟仓记账，不接券商、不下真实订单**；结果仅供研究参考，不构成投资建议。

## 触发条件

用户给出持仓截图（或文本持仓表）并说「同步持仓」「对齐实盘」等。若只有截图没有明确指令，先确认是否要按截图对齐。

## 一、提取截图数据

逐行读出每只股票：**6 位代码、股数、成本价**。截图若只显示名称/简称，用 `hitrading_quote`（op=`quote` 或 `search`）确认 6 位代码。

- 持仓行：`shares` 为截图持股数，`costPrice` 为截图成本价（正数）。
- 当日已清仓但仍显示的行：`shares=0`，`costPrice` 填截图成本价；若有「累计盈亏/持仓盈亏」金额，填入 `realizedPnl`，用于反推卖价。
- 截图被缩小时，用 `acp_read_original_image` 传消息引用（mNNNNN）读原图，避免看错小字。
- 代码必须归一化到 6 位数字；无法确定代码的行先向用户确认，不要猜。

整理成数组：

```json
[{ "symbol": "300476", "shares": 1000, "costPrice": 568.087, "name": "胜宏科技" },
 { "symbol": "688008", "shares": 0, "costPrice": 143.023, "realizedPnl": 8563.1, "name": "澜起科技" }]
```

## 二、先看当前模拟仓

调用 `hitrading_portfolio`：`action=list`。记录每只的 `shares` / `costPrice`，注意 `shares=0` 的墓碑行仍在列表里。

## 三、dryRun 预览（必做）

调用 `hitrading_portfolio`：

```json
{ "action": "sync", "dryRun": true, "holdings": [...] }
```

返回 `plans[]`，每项含 `action`（buy/sell/unchanged）、`shares`、`price`、反算依据 `from/to`。逐项检查：

- 反算价必须为正；若明显偏离近期行情（如相差数倍），说明截图股数/成本与模拟仓流水因果关系不成立，向用户确认，不要直接执行。
- `shares` 相同但 `costPrice` 差 ≥0.01 时 `sync` 会报错并要求 `setCost`：对 `shares>0` 的行改用 `action=setCost` 修正成本；对墓碑行（`shares=0`）`setCost` 不适用，说明情况后询问用户是否直接改记录。
- `unchanged` 的行不需要动作。

把计划摘要给用户确认（哪几只买/卖、股数、反算价），尤其是大手笔差异。

## 四、执行

用户确认后，用**同一份 holdings**再调一次，去掉 `dryRun`（或设 false）：

```json
{ "action": "sync", "holdings": [...] }
```

执行逻辑：先卖后买；清仓后同步修正墓碑行成本与对应买入流水，保证累计盈亏口径一致。回执含 `results[]` 与 `summary`（现金、总资产、当日盈亏、每只最终股数/成本/盈亏）。

## 五、报告

- 逐只列出：动作、股数、成交价、执行后股数/成本。
- 汇总：现金变化、总资产、当日盈亏；若与截图不一致，说明差异来源（现金规模、未提供的持仓、成本微差）。
- 明确：这是模拟仓记账行为，非真实交易，不构成投资建议。

## 反算口径（摊薄成本）

- 加仓 `S0→S1`：`P = (S1*C1 − S0*C0) / (S1−S0)`
- 减仓 `S0→S1`：`P = (S0*C0 − S1*C1) / (S0−S1)`
- 清仓 `S1=0` 且给 `realizedPnl`：`P = C1 + realizedPnl / S0`
- 成本差 <0.01 视作一致；股数相同但成本差 ≥0.01 不自动改价，须 `setCost`。

## HTTP 等价调用（无 Agent 工具时）

```bash
# 预览
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"portfolio.sync","args":{"dryRun":true,"holdings":[{"symbol":"300476","shares":1000,"costPrice":568.087}]}}'
# 执行：去掉 dryRun
```
