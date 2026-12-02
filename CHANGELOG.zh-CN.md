# 更新日志

> 中文 | [English](CHANGELOG.md)

本文件记录 Agent Token Monitor 的每次发布变更。
格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.8.0] - 2026-12-02

### 新增

- **悬停的那一步会亮起来**：鼠标悬停在步骤柱状图的某根柱子上时，它现在会从基线弹出（长高、变成面板前景色、身后升起一列光），与详情提示同时出现。高亮跟着指针在柱子上移动；新的一步导致图表重建时，高亮会交接到重建后指针所在的那根柱子。
- **更大的悬停区域**：每一步占据图表里的整列，而不只是那根细柱，详情更容易指到。

### 变更

- 悬停高亮改用**中性前景色**，不再用速率档位色：档位色表示「速率档位」并标记最新一步，指针的高亮不能和它混淆；即使指针停在最新那根柱子上，它也仍保留自己的档位色。

## [0.7.2] - 2026-12-02

### 变更

- **所有文档双语**：`README.md`、`CONTRIBUTING.md`、`CHANGELOG.md` 是英文原文，各有一个中文孪生文档（`README.zh-CN.md`、`CONTRIBUTING.zh-CN.md`、`CHANGELOG.zh-CN.md`）；每对文档顶部互相链接，章节顺序一一对应。

## [0.7.1] - 2026-12-02

### 变更

- **README 双语**：`README.md` 改为英文主文档（目录页的 “Read the README” 指向它），原中文说明移到 `README.zh-CN.md`，两份互相链接、章节一一对应。
- **修正上架说明**：目录新版本过了机器校验后还要**过 Orca 维护者的人工 review**，未通过时插件页显示 “Under review”，已上架的旧版本不受影响—— CONTRIBUTING §8 之前写的是「自动收录、无人工审核」，已改。

## [0.7.0] - 2026-12-01

### 新增

- **插件页图片**：清单新增 `icon`（256×256 图标）、`cover`（1600×1000 封面）与 5 张 `screenshots`（1280×800），Orca 插件页不再只有一行说明和一张通用占位图。封面与截图用的都是 Orca 里的**实拍**：实时会话、按步速率、多模型分账、定价配置、浅色主题。
- **仓库图片目录**：新增 `assets/`（图标 + 封面 + 五张截图），README 首屏换成封面与截图，`shot.png` 换成真实面板截图。
- **插件页说明重写**：清单 `description` 改为两句完整说明（测什么、从哪读、怎么计价、覆盖哪些 agent）；另补 `author`、`repository`、`homepage`。
- **步骤悬停详情**：鼠标悬停柱状图里任意一根柱子，弹出该步详情——时间、实测速率、in·out·think·cache 令牌、耗时、模型。柱子上的信息由 agent 自己报的字段渲染，不估算。

### 变更

- **步骤明细只留 4 条**：面板最上方的头条就是**最新一步**（速率 + 耗时 + 各档令牌），下面的明细因此不再重复它，只列**此前的 4 步**。柱状图里最新的一根用头条的速率配色标出，一眼能找到对应的那一步。
- 插件页与 README 的截图规格固定为：图标 ≥128×128、封面 ≥800×500、截图 ≥1280×800，截图合计 ≤8MB、每张 ≤1.5MB——这是目录校验的硬门槛，改图后必须 `orca plugin validate .` 全绿。

## [0.6.0] - 2026-12-01

### 新增

- **手动同步官方价**：Pricing 配置新增 **Sync models.dev** 按钮，仅在点击时联网拉取最新 models.dev 原厂挂牌价；成功后立即更新快照日期、模型数、API value、模型分账与官方价搜索，失败时保留当前价格本并显示错误。
- **运行时官方价缓存**：手动同步结果存入 `storage:own` 的 `prices.official.v1`，后续打开直接复用；缓存缺失或损坏时回退到随插件提交的 `src/price-book.ts`。个人覆盖值仍优先于官方价，导入 / 导出行为不变；发布脚本与运行时同步共用同一个原厂过滤器。

### 修复

- **官方价缓存启动与同步竞态**：缓存加载现在统一刷新快照日期、模型数、会话统计、模型分账与搜索；手动同步先完成时，迟到的旧缓存不会覆盖新价格。
- **官方价数据校验**：拒绝空价格本、非法日期、负数及非数值费率，避免同步成功后重启反而回退到内置价格。
- **定价覆盖即时刷新**：保存或删除个人费率后，会话统计与模型分账立即按新费率重算，不必等待下一次快照或关闭定价表单。
- **Orca / 原生会话合并**：只读当前 Orca profile 的 `agent-session-domain.db`，把 Orca 为 pi、omp、opencode2 分配的会话 id 映射到 agent 原生 id。面板、手动选择与 resume 继续使用 Host API 返回的会话 id，原生用量、模型、成本和步骤则正确合并，不再出现同一会话两行或焦点落到滞后 Host 行的问题；当前 pane、手动 pin 和最近历史会话都使用同一套映射。
- **omp 状态事件识别**：`agent.status.changed` 返回 Orca 会话 id 时先归一化为 agent 原生 id，自动焦点能跟随 omp pane；较新的状态事件不会被旧快照或乱序事件覆盖。
- **Pi 当前 pane 识别**：`agents.list` 和状态事件可能返回 Pi transcript 路径；现在归一化为文件名 UUID，并让焦点与 pane 状态同时匹配 Host 会话 id 和 `nativeSessionId`，当前 Pi 会话不会再被旧 omp pane 抢走。
- **旧 Pi 会话补查**：`piSessions` 的 `extraIds` 现在匹配 JSONL 文件名尾部的 UUID，因此被 Orca 点名但不在最近 40 个文件里的会话也能读到。
- **Pi 速度显示**：没有单步实测速率时，头条与状态栏改用实时估算速度，不再显示 0；pi/omp 在消息写入间隙保持最近实测速率，超过速度窗口无新增 token 才归零。
- **Steps 完整性**：pi、opencode、omp 默认返回全部步骤用于汇总与速率图；面板明细恢复为最近 8 步，柱状图保留最近 40 条。Pi 的 reasoning 从 output 中拆分，并在明细中单独显示 THINK；Pi 单步速率按 agent 报告的 durationMs 与完整生成 token 数计算。

### 变更

- 新增 `orcaSessionDbPath` 设置（默认使用当前 Orca profile）；数据库缺失、旧版本 Orca 或记录异常时安全回退。
- 刷新 models.dev 原厂挂牌价快照（219 个模型 / 20 家厂商），新增 `stepfun/step-5`，`stepfun-cn/step-5` 可按裸模型 id 命中官方价；发布脚本与运行时手动同步共用同一个过滤器。
- **Session details**：会话统计从 `Session totals` 改为四列两行紧凑矩阵，标签缩写为 `IN / OUT / THINK / CACHE / TOTAL / TTFT / API / BILLED`，次要备注合并为一行；窄侧栏自动回退两列。

## [0.5.0] - 2026-12-01

首个公开版本。

### 新增

- **当前会话面板**（HTML，侧边栏）：大号 t/s 头条（最近完成步骤的实测速率）、按步速率柱状图 + 最近 8 步明细（时间 / 速率 / in·out 令牌 / 耗时）、In / Out / Think / Cache / TTFT / Cost 统计格、多模型时展开分账。
- **三个原生数据源**：opencode（`~/.local/share/opencode/opencode.db`，按 `session_message` 行实时聚合，每次轮询约 2–6 ms）、pi（`~/.pi/agent/sessions/**/*.jsonl`）、omp（`~/.omp/agent/sessions/**/*.jsonl`，按文件名 UUID 增量读取；不用滞后的 `stats.db`）。其余 agent（Claude Code、Codex、Gemini 等）走 Orca Host API 与本机会话历史。
- **焦点选择**：`agents.list`（聚焦工作区）与 `agent.status.changed` 事件按时间戳合成，活动最新的会话成为面板主体；新增 `monitor.select` 协议手动钉住会话（`pinnedSessionId`），选中后压过自动判断，「Auto」交还。
- **状态栏**：显示焦点 agent 与实时速率（如 `OpenCode 142 t/s`），插件启用即启动 worker。
- **定价**：离线内置 models.dev 原厂挂牌价快照（221 个模型 / 20 家原厂 / 25 KB，运行时零网络）；面板内搜索官方价、手填四档费率、覆盖表、JSON 导入 / 导出。覆盖值存 `storage:own`，官方价本只读、永不改动。
- **10 项设置**：轮询间隔、Fast sampling（250 ms）、速度窗口、最大会话数、空闲剔除时长、显示空闲会话、状态栏开关，以及三个数据源的自定义路径。
- **工具**：`scripts/sync-prices.mjs` 从 models.dev 重新生成 `src/price-book.ts`（生成物，勿手改）。

### 已知限制

- **没有实时曲线**：agent 存储只在一步完成时才写 token，Orca 插件拿不到 opencode 的事件流（ACP over stdio），步与步之间的曲线只能是估算。面板只显示 agent 自己报的确认数字——原因见 README「为什么没有实时曲线」。
- pi 中无时序信息的消息，TTFT 与单步耗时显示 `—`。
- omp 只统计 assistant 消息，排除 toolResult 与后台 model_usage 计量。

### 升级说明

- 0.5.0 为首次上架版本，无升级兼容问题。
