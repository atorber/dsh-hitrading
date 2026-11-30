# 更新日志

本项目的版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)：不兼容改动升 major，向下兼容的功能升 minor，向下兼容的修复升 patch。

升级方式统一走脚本，不要在别处手改 `package.json` 的 `version`：

```bash
# 1) 先把本次改动写进下面的 [Unreleased] 段落
# 2) 升级版本（会把 Unreleased 定版为带日期的版本段落）
npm run bump -- minor     # 或 patch / major / 1.2.3
# 3) 提交并打 tag（脚本执行完会把这些命令打出来）
git add package.json CHANGELOG.md
git commit -m "chore(release): v1.2.0"
git tag -a v1.2.0 -m "v1.2.0"
git push origin main --follow-tags
```

打上 `v*.*.*` 标签后，`.github/workflows/release.yml` 会校验 tag 与 `package.json` 的版本一致，再打包并发布 GitHub Release。

## [Unreleased]

### 新增

- **模拟仓调整成本价**：持仓行新增「改成本」按钮与 `portfolio.setCost` op（`hitrading_portfolio` 工具新增 `setCost` action），调整后累计盈亏按（现价 − 新成本价）× 股数自动重算；现金与成交流水不受影响。
- **盘前竞价 Tab + `hitrading_auction` 工具**：展示 9:15–9:25 集合竞价阶段的全市场异动与重要信息——竞价异动分区（抢筹 ≥3% / 砸盘 ≤-3% / 竞价涨停 / 竞价跌停 / 我的自选）、四大指数竞价开盘涨跌、11 档涨跌家数分布、竞价量/竞价额/委比/委差、自选股竞价提示、较上一交易日对比；左侧最近 10 个交易日导航。
- 三态数据引擎：竞价时段实时轮询（腾讯批量行情，45s 缓存 + 并发限流熔断）；每日 09:25 由内置定时器自动采集定格快照落 SQLite（`auction` 表），收盘后可复盘竞价量与委比；无快照的历史交易日用全市场开盘价重建竞价涨跌（竞价量/委比标注「无法回溯」）。


### 变更

- 模拟仓成本价改为**摊薄成本**：每笔买入/卖出成交后按新订单重算成本价 =（累计买入金额 − 累计卖出金额）/ 当前股数，卖出盈利摊低、亏损摊高剩余持仓成本（与主流券商模拟盘一致）。
- 模拟仓当日盈亏改为**按成交订单分段计算**：昨日持仓×(现价−昨收) + 今日买入×(现价−买入价) + 今日卖出×(卖出价−昨收)，今日买入的持仓不再按昨收基准；接口对当日有成交的持仓额外返回 `dayBought` / `daySold` / `dayAvgBuy` / `dayAvgSell`。

## [1.1.1] - 2026-11-22

### 变更

- npm 发布流水线改用 npm Trusted Publishing（OIDC），移除 `NPM_TOKEN` Secret 依赖；provenance 由 npm 针对 OIDC 发布自动生成。

## [1.1.0] - 2026-11-22

自 v1.0.0 起的 35 次提交合并发布。控制台从 11 个 Tab 扩到 15 个，工具从 11 个增加到 13 个。

### 新增

- **涨停板 Tab**：按连板梯队（首板/二板/三板…）展示当日涨停股，含封板时间、封单资金、炸板次数与行业。
- **模拟仓**（原「持仓」Tab 改造）：带初始现金 171 万的本地记账账户，支持买入/卖出（按实时现价成交，可手输限价）、加权平均成本、成交流水与重置；持仓行末提供「加仓 / 卖出」快捷按钮。
- **当日盈亏**：模拟仓新增「当日盈亏（较昨收）」列与汇总指标，与「累计盈亏（相对成本）」分列展示。
- **领域分类**：自选股可设置大金融/消费/周期/科技（单选，默认空），支持按领域筛选与快速过滤。
- **龙虎榜**独立 Tab：按代码聚合去重、原因合并，配发散条形图与上榜汇总。
- **快讯 / 公告 / 微博**提升为顶部独立 Tab，支持「只看自选」过滤。
- **提取股票**：解析微博正文里的 A股标的并写入自选，Host 侧后台任务（离开页面不中断），支持专用模型选择。
- **量能模块升级**：情绪仪表、每日涨跌家数对比、三档操作参考（谨慎 / 过渡 / 参与）。
- 自选页新增「如何构建自己的股票池」方法论说明卡。
- 官网文档站（Astro + Starlight，含真实 GUI 截图与架构图）。
- `version` 操作与面板版本徽标：包名/版本/仓库/文档地址从 `package.json` 单一来源读取。
- CI / Release GitHub Actions：双 Node 版本语法、清单、打包与冒烟校验；打 tag 自动发布 npm。

### 修复

- 量能回退源改用腾讯真实成交额（`newfqkline` 日 K 第 9 列），历史区间逐日精确，`delta` 不再受价格水平漂移影响。
- 东财限流期间量能/广度/交易日历/强势股列表自动回退腾讯源，功能不中断。
- 强势股「+ 自选」按钮补全 busy 态与结果标记，避免误判为无响应。
- 腾讯回退源量柱颜色失效（补齐涨跌幅计算）。
- 官网首页 6 张功能卡片等高对齐；补全 pagefind arm64 optional 依赖。

### 变更

- 「行情自选」更名为「自选」；顶部菜单顺序调整为 自选 / 量能 / 强势股 / 涨停板 / 龙虎榜 / 快讯 / 公告 / 微博 / 模拟仓 / 选股 / 回测 / 预警。
- 取消「资讯」聚合页，其三个视图提升为顶级 Tab。
- 仓库从 `hitrading` 更名为 `dsh-hitrading`（包名 `@atorber/hitrading` 与插件 id 保持不变）。
- 数据源请求优化：失败熔断、股票池持久化到 SQLite、轮询降频。
- `peerDependencies` 的 `@deepseek-ai/dsh-tools` 范围从 `^0.2.2-rc.1` 改为 `>=0.2.2-rc.1 <1.0.0-0`，避免预发布版本被静默排除。

## [1.0.0] - 2026-11-09

首个公开版本：11 个 Agent 工具 + 11-Tab 控制台 + 独立本地 HTTP 服务（默认 8099），SQLite 持久化自选/持仓/预警，纯分析不下单。

[Unreleased]: https://github.com/atorber/dsh-hitrading/compare/v1.1.1...HEAD
[1.1.1]: https://github.com/atorber/dsh-hitrading/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/atorber/dsh-hitrading/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/atorber/dsh-hitrading/releases/tag/v1.0.0
