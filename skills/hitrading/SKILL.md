---
name: hitrading
description: >-
  A股行情、个股技术面分析、选股筛选、自选股与持仓管理、策略回测、快讯/公告/龙虎榜/微博。
  Use this skill when the user asks about Chinese A-share (沪深 A股) data: realtime
  quotes for a stock code like 600519/000001, K-line history, MA/MACD/RSI/KDJ
  indicators, screening stocks by PE/market-cap/change/turnover, managing a
  watchlist or portfolio, running a moving-average/MACD/RSI backtest, or reading
  A-share news flashes, announcements, 龙虎榜 and Weibo monitoring. Data and analysis only — never places
  real brokerage orders.
metadata:
  author: hitrading
  version: 1.0.0
---

# HiTrading — A股数据与分析能力

通过本机 HTTP 服务访问 A股行情与分析能力。服务与 HiTrading 面板、DeepSeek Harness 内的 Agent 工具共享同一份 SQLite 数据，读写实时互通。

> 所有结果仅供研究参考，**不构成投资建议**。数据来自公开免费接口，可能存在延迟或误差。

## 一、服务地址

默认监听 `http://127.0.0.1:8099`。**HiTrading 插件加载时会自动拉起该服务，通常无需手动启动**；若 Harness 未运行或服务未启动，再手动执行：

```bash
cd /Users/luyuchao/Documents/workgo/hitrading
node server.js
```

先做一次自检（连不上再考虑启动服务）：

```bash
curl -s http://127.0.0.1:8099/health
# → {"ok":true,"value":{"service":"hitrading","name":"@atorber/hitrading","version":"1.1.0","repo":"...","docs":"...","time":"..."}}

# 只想知道版本（面板头部右侧的 vX.Y.Z 徽标同源）
curl -s "http://127.0.0.1:8099/api?op=version"
# {"ok":true,"value":{"name":"@atorber/hitrading","version":"1.1.0","repo":"https://github.com/atorber/dsh-hitrading","docs":"https://atorber.github.io/dsh-hitrading/"}}
```

可选环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `HITRADING_PORT` | `8099` | 监听端口 |
| `HITRADING_HOST` | `127.0.0.1` | 绑定地址 |
| `HITRADING_TOKEN` | 空 | 设置后所有请求需带 `Authorization: Bearer <token>` |
| `HITRADING_DB` | `~/.dsh/storages/hitrading.db` | SQLite 路径 |

## 二、调用约定

- 统一入口：`GET /api?op=<op>&<参数>` 或 `POST /api`，body `{"op":"<op>","args":{...}}`
- 返回：成功 `{"ok":true,"value":...}`；失败 `{"ok":false,"error":"原因"}`（HTTP 400）
- 代码格式：6 位 A股代码（`600519`、`000001`、`300750`），也接受 `sh600519` / `600519.SH`
- 数组参数：GET 用逗号分隔（`symbols=600519,000001`），POST 用 JSON 数组
- 数值参数在 GET 中会自动转成数字

## 三、数据读取（只读）

### suggest — 证券模糊搜索（股票/ETF，名称/拼音/代码）

参数：`q`（关键词，必填）、`count`（1~10，默认 8）

```bash
curl -s "http://127.0.0.1:8099/api?op=suggest&q=茅台"
curl -s "http://127.0.0.1:8099/api?op=suggest&q=gzmt"
```

返回 `value.items[]`：`market(sh/sz) code name pinyin`。覆盖 A股（主板/创业板/科创板）与场内 ETF（含 QDII-ETF），排除指数/港股/场外基金。用户说「把茅台/沪深300ETF 加自选」而未给代码时，先 `suggest` 拿代码再 `watchlist.add`。

### quote — 实时行情

参数：`symbols`（数组，必填）

```bash
curl -s "http://127.0.0.1:8099/api?op=quote&symbols=600519,000001"
```

返回 `value.quotes[]`，每项含：`code name price prevClose open high low volume(手) amount(万元) change pctChange(%) turnover(%) pe pb totalMcap(亿) floatMcap amplitude limitUp limitDown time source`。

### kline — 历史 K线

参数：`symbol`（必填）、`period`（`day`/`week`/`month`/`m5`/`m15`/`m30`/`m60`，默认 day）、`limit`（1~1000，默认 60）

```bash
curl -s "http://127.0.0.1:8099/api?op=kline&symbol=600519&period=day&limit=60"
```

返回 `value.bars[]`：`date open high low close volume(股)`。

### analysis — 技术面 + 估值概览

参数：`symbol`（必填）

```bash
curl -s "http://127.0.0.1:8099/api?op=analysis&symbol=600519"
```

返回 `value.indicators`：`ma5 ma10 ma20 ma60 dif dea hist macdSignal rsi14 rsiSignal k d j kdjSignal close`，以及 `value.quote`（同 quote 单项）和 `value.bars`（最近 120 根日线）。

### screen — 全市场选股

参数：`sort`（`amount`/`changepercent`/`turnoverratio`/`mktcap`）、`limit`（1~300，默认 30）、`peMin peMax mcapMinYi mcapMaxYi pctMin pctMax turnoverMin`

```bash
curl -s "http://127.0.0.1:8099/api?op=screen&sort=changepercent&pctMin=5&turnoverMin=3&limit=20"
```

返回 `value.rows[]`：`code symbol name price change pctChange prevClose open high low volume amount pe pb totalMcapYi floatMcapYi turnover`。

### energy — 市场量能（沪深京日成交额）

参数：`days`（`20`/`40`/`60`，默认 20）

```bash
curl -s "http://127.0.0.1:8099/api?op=energy&days=20"
```

返回 `value.stats`：`date total delta ma5 rangeAvg rangeMax rangeMin pctSh pctCyb pctKc vsMa5Pct status`（金额单位：亿元；`status` 为 放量/平量/缩量，规则：最新合计较 5 日均额 ±10%）。**盘中**（最新交易日未收盘，`stats.intraday=true`）另有 `asOfText`（截至时刻）与 `sameTime{asOfText,latestCum,prevDate,prevCum,diff,diffPct,status}`（`prevDate`、`prevCum` 为前一交易日同一时刻的累计值，即对比基准）：此时 `total` 为今日截至 `asOfText` 的累计值，`status` 改按「今日累计 ÷ 昨日同一时刻的累计值」±10% 判定，`delta`、`vsMa5Pct` 为 null，`ma5` 与区间统计只按已收盘交易日计算（全天对比收盘后才有意义）；
`value.breadth`：`up down flat limitUp limitDown total upRatio`（当日涨跌家数与涨停跌停，数据源限流时缺省）；
`value.sentiment`：`score label zone{key,label,sustained,hint} parts{amount,breadth,limit} latestAmount ma5Amount vsMa5Pct intraday sameTimeDiffPct`——情绪评估（0-100）：量能40% + 涨跌家数35% + 涨停跌停25%；量能档位遵循「1万亿以下谨慎区、1.5万亿以上参与区（持续=强力做多，不持续=警惕头部）」。盘中（`intraday=true`）档位按近 5 日日均（不含今日）定，`latestAmount` 即该定档金额、`vsMa5Pct` 为 null，另给出 `sameTimeDiffPct`（今日累计较昨日同一时刻的 %，缩量 10% 以上时量能分同样打折）；
`value.series[]`：`date sh sz bj total delta ma5 pctSh pctCyb pctKc`（按日期升序，最后一条为最新交易日；盘中该条带 `partial:true asOfText`，`delta`、`ma5` 为 null）。

口径：沪市=上证指数成交额，深市=深证综指成交额，京市=北证50成分股成交额（北交所无全市场指数）；盘中最新一根为当日截至当前时刻的累计值，不参与全天对比。

### energyIntraday — 市场分钟量能（近 5 个交易日累计成交额对比）

参数：无

```bash
curl -s "http://127.0.0.1:8099/api?op=energyIntraday"
```

用途：判断**当前量能相对昨日同期**是放量还是缩量（日级 `energy` 盘中也会给出同一评估 `stats.sameTime`；其最新一根要收盘后才是全天值）。

返回 `value.series[]`：`date isLatest total coveredTo cum[]`——各交易日**开盘起截至每一分钟的累计成交额**（亿，沪深两市合计、不含京市——腾讯分时不提供北证50 分钟成交额，京市约占全市场 1%），按日期升序，共 5 个交易日（含最新交易日）；`cum` 与 `value.minutes[]`（`570`=09:30 起，跳过午休接 `781`=13:01，至 `900`=15:00，共 241 个）等长；盘中最新交易日的 `coveredTo` 为当前分钟的下标，其后的 `cum` 不再增长；`value.compare`：`asOfText latestCum prevDate prevCum diff diffPct status prior[{date,cum}]`——最新交易日截至当前分钟 vs 前一交易日（`prevDate`，对比基准）同一分钟的累计值（`status` 为同期评估：较昨日同期 ±10% 记为放量/缩量，其余平量；`prior` 为其余各交易日同一分钟的累计值）；`value.notes[]`：数据口径说明；由分钟数据累计的全天合计不含京市，比日级成交额（沪深京合计）低约 1%，同期对比双方口径相同、不受影响；`value.stale`：true 表示分钟数据源暂时取不到最新数据，当前为 10 分钟内最近一次成功的结果（以其中的「截至」时刻为准）。

### powerful — 强势股（当日涨幅 > 7%）

参数：`date`（`YYYY-MM-DD`，可选，默认最新交易日；仅支持最近 10 个交易日）

```bash
curl -s "http://127.0.0.1:8099/api?op=powerful"
curl -s "http://127.0.0.1:8099/api?op=powerful&date=2026-11-06"
```

返回 `value.items[]`：`code name pct(当日涨幅%) close(前复权收盘) industry zt{ lbc(连板) fbt(首封) fund(封单,元) zbc(炸板) zttj{days,ct} } latestPct latestPrice(当前实时涨跌/价)`；
`value.dates[]`（降序）：`date count isLatest` —— 最近 10 个交易日每日强势股数量；
`value.stats`：`count ztCount maxLbc avgPct`。
历史日期首次查询会扫描全市场日K（约 20 秒）并按日缓存进 SQLite，之后秒出。扫描被数据源限流中止时会报错并保存进度，稍后重试可从中断处继续。

**数据源限流时的表现**：各工具的请求都经过统一调度（按数据源控制间隔与并发、合并重复请求）。数据源限流时，行情与广度会沿用最近一次成功结果（页面与部分输出标注「数据源暂未更新」），持续失败则返回「正在冷却」的错误——稍等片刻后重试即可，无需反复调用。

### limitup — 涨停板（按连板梯队分组）

参数：`date`（`YYYY-MM-DD`，可选，默认最新交易日；仅支持最近 10 个交易日）

```bash
curl -s "http://127.0.0.1:8099/api?op=limitup"
curl -s "http://127.0.0.1:8099/api?op=limitup&date=2026-11-18"
```

返回 `value.items[]`：`code name price pct amountYi floatMcapYi totalMcapYi turnover lbc(当前连续涨停板数) fbt(首封时间) lbt(最后封板) fundWan(封单,万元) zbc(炸板次数) industry zttj{days,ct}`；
`value.groups[]`：`{ lbc, label(首板/二板/三板…), count }`（按 lbc 升序）；
`value.dates[]`（降序）：`date count(当日涨停家数) isLatest` —— 最近 10 个交易日；
`value.stats`：`count firstCount againCount maxLbc maxBoard brokenCount avgFundWan totalFundYi`。
分组口径为**当前连续涨停板数**（`lbc`），不是区间累计板数 `zttj.ct`；最新交易日为盘中实时数据（可能开板/新增），收盘后定稿。

### auction — 盘前竞价（9:15–9:25 集合竞价）

参数：`date`（可选，默认最新交易日；仅支持最近 10 个交易日）、`force`（竞价时段跳过 45s 缓存）

```bash
curl -s "http://127.0.0.1:8099/api?op=auction"
curl -s "http://127.0.0.1:8099/api?op=auction&date=2026-11-20"
```

三态口径：
- `phase:"live"`（交易日 9:15–9:25）：全市场竞价实时数据（腾讯批量行情，45s 缓存），价格随撮合变动、可撤单，`value.countdown` 为距 9:25 定格秒数；
- `phase:"snapshot"`：9:25 定格快照（插件/独立服务内置定时器每日 09:25 自动落库），竞价格/竞价量/委比收盘后不再变化，可复盘；
- `phase:"rebuild"`：无快照的交易日（功能上线前）用全市场开盘价重建竞价涨跌与家数分布，`items[].volume/amount/orderRatio` 为 `null`（无法回溯）。

返回 `value`：`date phase phaseLabel clock countdown dates[]`（含 `hasSnapshot`）、
`indices[]`（四大指数 `{code name open prevClose openPct}`，竞价开盘涨跌）、
`items[]`（`code name open(竞价格) prevClose openPct volume(手) amount orderRatio(委比%) unmatched(委差手) industry ts`，按竞价涨幅降序）、
`stats`（`total valid up down flat limitUp limitDown high3 low3 avgPct medianPct volumeShou amountYi hasVolume`）、
`distribution[]`（11 档半开区间涨跌家数）、`watchlist[]`（自选股竞价提示，`tag` = 竞价涨停/竞价跌停/大幅高开/大幅低开/高开/低开/平开）、
`compare`（较上一交易日 `deltaUp deltaLimitUp deltaAvgPct`）、`note sources`。

### weibo — 微博监控与股票提取

参数：`action`（`list` 查看 / `extract` 提取股票）、`page`、`pageSize`（1~200）、`userId`、`keyword`、`days`、`batch`（extract 条数，1~50，默认 20）

```bash
# 列表（需本地 Weibo Crawler 服务，默认 127.0.0.1:15001）
curl -s "http://127.0.0.1:8099/api?op=weibo&pageSize=10"
curl -s "http://127.0.0.1:8099/api?op=weibo&keyword=DRAM&days=3"
```

`extract` 启动**后台提取任务**：用模型解析未提取的微博，把提到的 A股标的写入自选（已存在只更新最后提及时间），并对微博打「已提取」标记、不重复处理。任务在 Host 侧运行，刷新页面/切 Tab 不会中断；用 `action=task` 查进度，`action=cancel` 停止。**仅 Harness 内可用**（需要模型通道，独立 8099 服务不支持）：

```bash
# 在 Harness 对话里说：把微博里提到的股票提取出来
```

任务返回结构：`{ id, status(running/done/error/cancelled/interrupted), processed, batches, withStocks, remaining, added[], updated[], error }`；
同一时刻只有一个任务在跑，重复调用返回当前任务状态（`alreadyRunning: true`）。

返回 `value.items[]`：`id screenName text createdAt attitudes comments reposts extracted{at,stocks[]}`；
`extract` 返回 `processed pendingLeft withStocks added[] updated[] message`。

### news — 快讯 / 公告 / 龙虎榜

参数：`type`（`news`/`announcement`/`lhb`，必填）、`symbol`（公告可按代码过滤）、`count`（1~50，默认 20）

```bash
curl -s "http://127.0.0.1:8099/api?op=news&type=news&count=10"
curl -s "http://127.0.0.1:8099/api?op=news&type=announcement&symbol=600519"
curl -s "http://127.0.0.1:8099/api?op=news&type=lhb&count=20"
```

- `news`：`title summary showTime code`
- `announcement`：`code name title noticeDate artCode`
- `lhb`：`date code name close changeRate netBuyAmt(元) buyAmt sellAmt reason turnover`

### backtest — 策略回测

参数：`symbol`（必填）、`strategy`（`ma_cross`/`macd_cross`/`rsi_reversal`，必填）、`limit`（默认 250）、`initial`（默认 100000）、`fast`/`slow`（ma_cross，默认 5/20）、`rsiLow`/`rsiHigh`（rsi_reversal，默认 30/70）

```bash
curl -s "http://127.0.0.1:8099/api?op=backtest&symbol=000001&strategy=ma_cross&limit=250"
```

返回：`final totalReturnPct annualizedPct maxDrawdownPct sharpe tradeCount winRate trades[](buyDate buyPrice sellDate sellPrice shares pnl pnlPct) holdingShares equityCurve[] barCount`。

## 四、本地数据读写（与 GUI 共享）

### 自选股

自选股支持**关注度**分级（`basic` 基础股（默认）/ `selected` 精选股 / `trading` 交易股）、**领域分类**（单选，可空：`finance` 大金融 / `consumer` 消费 / `cyclical` 周期 / `tech` 科技）与**多标签**（每只≤10个，单个≤12字）。

```bash
# 查询（含实时行情）
curl -s "http://127.0.0.1:8099/api?op=watchlist.list"

# 按关注度、领域或标签过滤（domain=none 查未分类）
curl -s "http://127.0.0.1:8099/api?op=watchlist.list&tier=selected"
curl -s "http://127.0.0.1:8099/api?op=watchlist.list&domain=tech"
curl -s "http://127.0.0.1:8099/api?op=watchlist.list&domain=none"
curl -s "http://127.0.0.1:8099/api?op=watchlist.list&tag=白酒"

# 新增（可指定关注度、领域与标签）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"watchlist.add","args":{"symbols":["600519","000001"],"tier":"selected","domain":"consumer","tags":["白酒","核心资产"]}}'

# 修改关注度
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"watchlist.setTier","args":{"symbols":["600519"],"tier":"trading"}}'

# 设置领域分类（单选；传空 domain 清除）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"watchlist.setDomain","args":{"symbols":["600519"],"domain":"consumer"}}'

# 设置标签（全量替换）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"watchlist.setTags","args":{"symbols":["600519"],"tags":["白酒","龙头"]}}'

# 删除
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"watchlist.remove","args":{"symbols":["600519"]}}'
```

`list` 返回 `items[]`：`symbol name price pctChange tier tags addedAt pctN`，另含 `counts`（各关注度数量）与 `tagCloud`（各标签数量）。`pctN` 为 `{1,2,3,4,5,10,15,20,30}` 各周期的累计涨跌幅：T-n = (最新价 − T-(n+1) 日收盘) / T-(n+1) 日收盘（近 n+1 个交易日，T-1 即近 2 日累计、T-2 为近 3 日累计）。旧数据无 `tier`/`tags` 时视为 `basic`/空。

### 模拟仓（买卖 / 一句话下单 / 调成本价 / 持仓 / 流水）

纯本地记账的模拟交易，**不接券商、不下真实订单**。带现金账户（初始 171 万 + 已有持仓按成本价折算为初始投入）。买入/卖出默认按实时现价成交，可指定价格（限价模拟）；`portfolio.buy` / `portfolio.sell` / `portfolio.setCost` 的 `symbol`（或控制台下单输入框）均支持传入 **6 位代码或股票名称/拼音**，优先精确匹配本地持仓与自选，再调用 `suggest` 自动查出股票代码（精确/唯一命中自动解析，卖出/调成本时多候选且仅持有其中 1 只优先取该持仓；其他多候选绝不猜测，返回候选列表提示确认）。控制台下单「代码/名称」输入框支持输入名称/拼音防抖联想下拉、失去焦点自动回填代码并拉取实时价，以及直接点「买入/卖出」自动查码执行；也支持**一句话下单** `{"op":"portfolio.sentence","args":{"text":"买入胜宏科技500股价格145.11"}}`——动词（买入/卖出/清仓）+ 名称或 6 位代码 + 股数（500股 / 0.5手）+ 价格（价格145.11 / @145.11 / 145.11元，留空按现价），名称先查持仓与自选再联网模糊搜索（非精确命中返回 `needConfirm` 与候选列表），「清仓」自动按全部持仓卖出。面板持仓行末的「加仓」预填代码并清空股数（输入追加股数后点买入，成本按加权平均更新），「卖出」预填代码与全部持股（可改股数部分卖出），「改成本」预填当前成本价（修改后确认，累计盈亏按新成本重算），工具栏另有一句话下单输入框（回车即执行）。

```bash
# 查询持仓（含现金、总资产、当日盈亏与累计盈亏）
curl -s "http://127.0.0.1:8099/api?op=portfolio.list"

# 买入（支持代码或股票名称/拼音；价格留空 = 实时现价；可指定限价）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"portfolio.buy","args":{"symbol":"600519","shares":100}}'
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"portfolio.buy","args":{"symbol":"贵州茅台","shares":100}}'
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"portfolio.buy","args":{"symbol":"600519","shares":100,"price":1400}}'

# 卖出（支持代码或名称；校验持仓，超卖报错；卖完自动移除）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"portfolio.sell","args":{"symbol":"600519","shares":50}}'

# 调整持仓成本价（支持代码或名称；记账修正：累计盈亏按新成本重算，现金与成交流水不变）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"portfolio.setCost","args":{"symbol":"600519","costPrice":1400}}'

# 智能对齐实盘持仓：先 dryRun 预览反算的买卖动作，确认后去掉 dryRun 执行
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"portfolio.sync","args":{"dryRun":true,"holdings":[{"symbol":"600519","shares":200,"costPrice":1400}]}}'
# holdings: [{symbol,shares,costPrice,realizedPnl?}, ...]；shares=0 表示已清仓，realizedPnl 为截图累计盈亏（反推卖价）

# 成交流水（时间倒序，count 默认 50，上限 200）
curl -s "http://127.0.0.1:8099/api?op=portfolio.trades&count=20"

# 重置模拟仓（清空持仓/流水，现金回到初始资金；keepPositions=true 保留持仓）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"portfolio.reset","args":{}}'
```

`list` 返回 `items[]`：`symbol name shares prevShares costPrice price pctChange marketValue pnl pnlPct dayPnl baseDayPnl opDayPnl`，另含 `cash`（可用现金，可修正）、`initialCash`（初始资金，默认 1710000，可修正）、`totalValue`（持仓市值 = Σ现价×股数）、`totalAssets`（**总资产 = 现金 + 持仓市值**）、`realizedPnl`（**已兑现 = 总资产 + 持仓浮盈 − 初始资金 = 累计盈亏 − 持仓浮盈**，已实现部分，正数=盈利、负数=亏损；派生值，不可直接修正）、`realizedReplay`（流水重放参考值，仅供对账）、`realizedAdjustment`（固定 null，兼容字段）、`lossTotal`（累计亏损额 = −已兑现，兼容字段）、`openPnl`（**持仓浮盈 = Σ仅在持行(实时价 − 成本价)×股数**，锚成本口径、实时价驱动，不含墓碑行）、`netPnl`（**累计盈亏 = 总资产 − 初始资金 = 已兑现 + 持仓浮盈**，恒等成立）、`pnlFromAssets`（与 `netPnl` 同值，兼容字段）、`assetsGap`（兼容字段，新口径恒为 0/null）、`openPnlAnchor`（与 `openPnl` 同值的旧字段名，保留兼容）、`floatAdj`（`openPnl` 旧别名，同值）、`totalPnl`（全部行的摊薄盈亏合计，含墓碑行周期已实现，仅兼容）、`totalDayPnl`、`totalBaseDayPnl`（**昨日持仓基准当日盈亏** = Σ(现价−昨收)×昨日持股，即若今日不操作时的当日盈亏）、`totalOpDayPnl`（**今日操作盈亏增量** = `totalDayPnl − totalBaseDayPnl` = Σ[今日买入×(现价−买入均价) + 今日卖出×(卖出均价−现价)]，展示今日操作相对不操作当日盈亏的差异，正数=操作优于不操作）、`dayPnlSettled`、`clearedHistory`（已了结持仓周期，见下；**文本输出默认折叠**，只在末尾给「另有 N 个已了结持仓周期」概要，需要明细时传 `includeCleared:true`；页面另有「已了结持仓」按钮切换）、`quotesOk`（行情是否取到）、`quotesReliable`（行情可靠 = `quotesOk` 且全部持仓均有报价；`false` 时 `totalValue`/`totalAssets`/`netPnl`/`openPnl`/`floatAdj`/`totalDayPnl`/`dayPnlSettled`/`totalPnl` 全部置 `null`，**不以缺价持仓市值 0 估值**，消费方应显示「行情不可用」而非当 0 处理）。`totalDayPnl` 为**逐持仓口径**：各持仓行 `dayPnl` 之和。**只由持仓股数、当日买卖成交与昨收/实时价决定，与现金、总资产、收盘快照无关**，因此修正现金（`setCash`）或初始资金（`setInitial`）不会改变当日盈亏。今日清仓的行以墓碑行保留并计入当日盈亏，故**清仓/日内往返不丢已实现盈亏**；`dayPnlSettled` 为兼容字段（新口径下恒为 `null`）。成本价按成交订单**摊薄重算**：每笔成交后 成本 =（累计买入金额 − 累计卖出金额）/ 当前股数（卖出盈利摊低、亏损摊高），`buy`/`sell` 回执的 `position.costPrice` 即成交后新成本。逐持仓 `dayPnl` 为**该股当日盈亏**，按成交订单分段计算：昨日持仓×(现价−昨收) + 今日买入×(现价−买入均价) + 今日卖出昨仓×(卖出均价−昨收) + 今日卖出今买×(卖出均价−买入均价)，今日买入部分不按昨收基准；当日有成交的持仓额外带 `dayBought` / `daySold` / `dayAvgBuy` / `dayAvgSell`；每行另带 `prevShares`（**昨日持股** = 日初持股 = 当前股数 + 今日卖出 − 今日买入，无成交时与 `shares` 相同）、`baseDayPnl`（**昨日持仓基准当日盈亏** = (现价−昨收)×昨日持股）与 `opDayPnl`（**今日操作盈亏增量** = `dayPnl − baseDayPnl` = 今日买入×(现价−买入均价) + 今日卖出×(卖出均价−现价)），持仓表「持股」列按「最新/昨日」展示、并新增「操作增量」列。`pnl` =（现价 − 成本价）× 股数，为**累计盈亏**（摊薄口径）。**当日清仓的持仓保留「墓碑行」**（`shares=0` + `closedAt`）：列表继续显示该股，**保留当日盈亏与总盈亏**（总盈亏 = 该持仓周期累计已实现 = 累计卖出金额 − 累计买入金额，摊薄口径重放；`pnlPct` 以该周期累计买入金额为分母），**持股数显示 0、市值置空**，成本价保留（清仓时点摊薄成本），下一交易日起不再显示（按交易日历最新交易日判断，周末仍可见最近清仓）；当日再买入自动复活为全新持仓（成本按买价重新起算）。**六项账户数据口径（现行，用户定义）**：`cash` 与 `initialCash` 是录入值，可直接修正（`portfolio.setCash` / `portfolio.setInitial`）；`totalValue`（持仓市值）、`totalAssets`（总资产）与 `openPnl`（持仓浮盈）由持仓与实时行情计算，不可直接修正；`realizedPnl` = `totalAssets + openPnl − initialCash`（= `netPnl − openPnl`，已实现部分）为派生值，不可直接修正；恒等：**`realizedPnl + openPnl = netPnl = totalAssets − initialCash`**。当日层 `totalDayPnl = 今日 totalAssets − 上一交易日收盘 totalAssets`（账户口径，清仓不丢）。行情失败（`quotesReliable=false`）时所有依赖报价的金额字段置 `null` 并提示「行情不可用」，不以 0 估值误导。`setCost` 回执含 `costAdjusted symbol name shares costPrice prevCostPrice`，调整后 `pnl/pnlPct/openPnl/netPnl` 自动按新成本重算，现金与流水不受影响。**`setCash` 修正可用现金**（录入值）：入参 `cash`（现金目标值 ≥0）或 `adjustment`（当前现金上的增量，二选一）；回执含 `cashAdjusted prevCash cash initialCash totalValue totalAssets realizedPnl openPnl netPnl`，**不改流水、不改持仓成本、不改初始资金**；已兑现 = 初始资金 − 总资产 会随之自动重算。**`setInitial` 修正初始资金**（录入值，默认 1710000）：入参 `initial`（正数）；回执含 `initialAdjusted prevInitial initial cash totalAssets realizedPnl openPnl netPnl`。**已兑现不支持手动修正**（无 `setRealized`）：需要调整账户时修正现金或初始资金，已兑现自动重算。**`sync` 智能对齐实盘**：入参 `holdings=[{symbol,shares,costPrice,realizedPnl?}]`（`shares=0` 表示已清仓，`realizedPnl` 为截图累计盈亏用于反推卖价）与 `dryRun`；按摊薄成本口径反算每只需补的买卖股数与成交价（加仓 `P=(S1·C1−S0·C0)/ΔS`、减仓 `P=(S0·C0−S1·C1)/ΔS`、清仓给 `realizedPnl` 时 `P=C1+realizedPnl/S0`），先卖后买走 `buy`/`sell` 补齐流水，清仓后同步修正墓碑行成本与买入流水；`dryRun=true` 只返回 `plans[]`（含 action/shares/price/from/to），不落盘，确认后去掉 `dryRun` 执行并返回 `results[]` + `summary`。股数相同但成本差 ≥0.01 会报错要求改用 `setCost`（墓碑行需直接改记录）。`clearedHistory[]` 为成交流水重放出的**全部已了结持仓周期**（每清仓一次归档一条，最多 50 条、最近在前）：`symbol name openedAt closedAt heldDays buySum sellSum realized`，`realized` 即该周期已实现盈亏（摊薄口径），「已了结持仓」表与持仓浮盈/已兑现指标卡据此展示。`trades` 返回 `items[]`（`id time side symbol name price shares amount`，`time` 为 UTC ISO，展示须经 `bjStamp` 转北京时间）。

盘中盈亏采样：交易日交易时段（9:25–11:30、13:00–15:00）每分钟自动落盘一个点，午休 11:30–13:00 不采样（独立 `intraday` 表，key=`日期:hh:mm`，同分钟幂等；每个点另带 `stocks[{symbol,name,dayPnl,closed?}]` 逐持仓个股当日盈亏，与 `portfolio.list` 的 items 同口径，含当日清仓墓碑行 `closed=true`，旧采样点无此字段）；行情取数失败的分钟**跳过不落盘**（避免把取数失败记成当日盈亏 0，趋势图自然跨过缺口）；「持仓空 + 现金=初始资金 + 无盈亏」判定为账本未就绪（进程重启后首个采样曾读到空库）同样**跳过不落盘**，收盘记录遇此抛错由下一分钟重试；`intraday` 返回 `{date today items[] max min first last close sampledAt range water waterReliable drawdown indexWater indexWaters}`，`items` 按 `minutes` 升序（`t`=`hh:mm`、`minutes`=分钟数、`totalDayPnl`/`totalAssets` 等），`max`/`min` 为当日最高/最低采样点（前端趋势图据此标注），`close` 为该日收盘记录（若有），`water` 为账户当前当日盈亏水位（0~100%），`drawdown` 为峰值回撤金额（元），`indexWaters` 并行返回 **沪深300（`hs300`）、科创50（`kcb50`）、创业板指（`cybz`）** 截至最后采样时刻的同口径日内水位与分时水位序列 `series[{m, w}]`（单指数失败不影响其它；`indexWater` 为兼容字段，同 `indexWaters.hs300.water`）。

每日盈亏记录：交易日 15:00 后自动记录当日账户快照（`date` 唯一，同日手动记录覆盖，不覆盖自动之外的逻辑见下）；`daypnl` 支持可选 `month`（`YYYY-MM`）过滤与 `count` 条数上限（默认 30、上限 500），返回 `items[]`（`date cash totalValue totalAssets totalPnl totalDayPnl maxDayPnl maxDayPnlAt minDayPnl minDayPnlAt totalBaseDayPnl totalOpDayPnl positions recordedAt source`，最近在前）、`monthly[]`（**按月全量累计，不受 `count`/`month` 截断影响**：`month days pnlDays totalDayPnl maxDays totalMaxDayPnl baseDays totalBaseDayPnl opDays totalOpDayPnl winDays lossDays flatDays bestDay worstDay endAssets endCash firstDate lastDate`；`totalBaseDayPnl` 仅整月全覆盖时汇总，否则 `null`；`totalMaxDayPnl` = Σ 各交易日 `maxDayPnl`，仅统计有数据的 `maxDays` 天，无数据时 `null`，为各日盘中最高盈亏的直接加总、非可实现收益，仅供复盘参考）、`totalDays` 与 `today`；`daypnlRecord` 手动一键记录/覆盖当日记录，回执含 `overwritten` 与 `prevTotalDayPnl`。当日盈亏为该时点的账户当日盈亏合计（分段口径同上）；`maxDayPnl`/`minDayPnl` 为该日 9:25–15:00 盘中采样 `totalDayPnl` 的最高/最低值（含记录时点当前值），`maxDayPnlAt`/`minDayPnlAt` 为对应 `HH:mm`，旧记录无采样数据时缺省（`daypnl` 的 `items` 与 `monthly` 会从 `intraday` 只读补齐）。

### 预警

```bash
# 查询（triggered=true 表示已触发）
curl -s "http://127.0.0.1:8099/api?op=alerts.list"

# 创建：600519 价格上破 1500
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"alerts.create","args":{"symbol":"600519","condition":"price_above","value":1500}}'

# 删除
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"alerts.delete","args":{"id":"<规则id>"}}'
```

`condition` 可选：`price_above`（价高于）/`price_below`（价低于）/`pct_above`（涨幅高于）/`pct_below`（涨幅低于）。

> 预警的**定时检查**由 HiTrading 面板（Harness 运行时）执行；本服务提供规则的增删查与 `triggered` 状态读取。

### 数据同步（S3）

```bash
# 查看配置（SecretKey 掩码返回）
curl -s "http://127.0.0.1:8099/api?op=sync.config.get"

# 配置任意 S3 兼容存储（AWS S3 / 阿里云 OSS / 腾讯云 COS / MinIO / 浪潮云 OSS…）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" \
  -d '{"op":"sync.config.set","args":{"endpoint":"https://oss.cn-north-3.inspurcloudoss.com","bucket":"mybucket","prefix":"hitrading","region":"cn-north-3","accessKeyId":"AK...","secretAccessKey":"SK..."}}'

# 测试连接 / 上传备份（latest 覆盖 + history 按次版本）
curl -s "http://127.0.0.1:8099/api?op=sync.test"
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" -d '{"op":"sync.push","args":{"keepVersions":true}}'

# 恢复：先预览差异（dryRun，逐表 remoteCount/localCount/toUpdate/toAdd/localOnly），确认后 apply:true 写入
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" -d '{"op":"sync.pull"}'
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" -d '{"op":"sync.pull","args":{"apply":true}}'

# 撤销最近一次恢复（写入前自动快照本地数据）
curl -s -X POST http://127.0.0.1:8099/api -H "Content-Type: application/json" -d '{"op":"sync.rollback"}'
```

同步范围：`watchlist / positions / cash / trades / daily / intraday / alerts / weibo` 八张业务表；缓存类表（盘前竞价、强势股缓存）不同步。恢复为**合并式**（云端同名 key 覆盖本地，本地独有条目保留）。SecretKey 只存本机（`~/.dsh/storages/hitrading.db` 的 `sync` 表），不随备份上云。签名 AWS SigV4，零第三方依赖。

## 五、Python 封装示例

```python
import requests

class HiTrading:
    def __init__(self, base="http://127.0.0.1:8099", token=None):
        self.base = base
        self.headers = {"Authorization": f"Bearer {token}"} if token else {}

    def _post(self, op, **args):
        r = requests.post(f"{self.base}/api", json={"op": op, "args": args},
                          headers=self.headers, timeout=30)
        data = r.json()
        if not data.get("ok"):
            raise RuntimeError(data.get("error"))
        return data["value"]

    def _get(self, op, **params):
        r = requests.get(f"{self.base}/api", params={"op": op, **params},
                         headers=self.headers, timeout=30)
        data = r.json()
        if not data.get("ok"):
            raise RuntimeError(data.get("error"))
        return data["value"]

    def quotes(self, *symbols):      return self._get("quote", symbols=",".join(symbols))["quotes"]
    def kline(self, symbol, period="day", limit=60):
        return self._get("kline", symbol=symbol, period=period, limit=limit)["bars"]
    def analysis(self, symbol):      return self._get("analysis", symbol=symbol)
    def screen(self, **filters):     return self._get("screen", **filters)["rows"]
    def news(self, type="news", **kw): return self._get("news", type=type, **kw)["items"]
    def backtest(self, symbol, strategy="ma_cross", **kw):
        return self._post("backtest", symbol=symbol, strategy=strategy, **kw)

    def watchlist(self):             return self._get("watchlist.list")["items"]
    def watch_add(self, *symbols):   return self._post("watchlist.add", symbols=list(symbols))
    def watch_remove(self, *symbols):return self._post("watchlist.remove", symbols=list(symbols))

    def portfolio(self):             return self._get("portfolio.list")
    def buy(self, symbol, shares, price=None):
        return self._post("portfolio.buy", symbol=symbol, shares=shares, price=price)
    def sell(self, symbol, shares, price=None):
        return self._post("portfolio.sell", symbol=symbol, shares=shares, price=price)
    def set_cost(self, symbol, cost_price):
        return self._post("portfolio.setCost", symbol=symbol, costPrice=cost_price)
    def trades(self, count=50):      return self._get("portfolio.trades", count=count)["items"]
    def reset_portfolio(self):       return self._post("portfolio.reset")

    def auction(self, date=None):    return self._get("auction", date=date)

    def alerts(self):                return self._get("alerts.list")["items"]
    def alert_add(self, symbol, condition, value):
        return self._post("alerts.create", symbol=symbol, condition=condition, value=value)
    def alert_remove(self, rule_id): return self._post("alerts.delete", id=rule_id)

# 用法
ht = HiTrading()
print(ht.quotes("600519", "000001"))
print(ht.screen(sort="changepercent", pctMin=5, limit=10))
ht.watch_add("600519")
```

## 六、常见任务配方

**看某只股票现在什么情况**
1. `analysis` 拿指标与估值 → 2. 需要走势时 `kline` 取日线 → 3. 汇报时说明数据时间与「不构成投资建议」。

**找符合条件的股票**
1. `screen` 用 `sort` + 区间过滤 → 2. 对命中前列的股票用 `quote`/`analysis` 复核 → 3. 输出表格并注明筛选条件。

**开盘前快速了解市场竞价情绪**
1. `auction` 看四大指数竞价涨跌、高开/低开家数、竞价涨停与大幅高开名单 → 2. 结合 `watchlist` 提示关注自选股竞价异动 → 3. 9:25 定格后再确认一次（`phase:"snapshot"`），再决定开盘操作。

**跟踪模拟仓持仓**
1. `portfolio.list` 取市值、当日盈亏与累计盈亏 → 2. 结合 `news`（公告/龙虎榜）补充事件 → 3. 区分「数据事实」与「你的判断」。

**验证一个策略想法**
1. `backtest` 选 `ma_cross`/`macd_cross`/`rsi_reversal` → 2. 对比 `totalReturnPct`/`maxDrawdownPct`/`sharpe` → 3. 明确说明是历史回测，未来不可预知。

## 七、边界与注意事项

- **只做分析，不做交易**：本服务不连接券商，无下单能力。
- 数据是公开免费源的聚合结果，**不保证实时与准确**；任何结论都要标注来源与时间。
- 写操作（`watchlist.add`/`portfolio.buy`/`portfolio.sell`/`alerts.create` 等）会立即改变本机共享数据，**会影响 HiTrading 面板与 Harness 内 Agent 看到的内容**，执行前确认用户意图。
- 服务未启动时先启动它；若开启 `HITRADING_TOKEN`，所有请求都要带 Bearer token。
- 所有输出需附「仅供研究参考，不构成投资建议」。
