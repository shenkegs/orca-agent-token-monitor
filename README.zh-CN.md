# Agent Token Monitor

> 中文 | [English](README.md)

![Agent Token Monitor](assets/cover.png)

Orca 插件：**当前会话**的 token 速度与用量。opencode、pi、omp、Claude Code……任何 Orca 追踪的 agent，一个面板全览。界面按 [openchamber-token-meter](https://github.com/shenkegs/openchamber-token-meter) 的 token meter 设计：大号 t/s 头条、**按步统计**（速率柱状图 + 步骤行）、IN/OUT/THINK/CACHE/TTFT/API/BILLED 统计格、多模型分账、可配置定价。

> 面板只显示**确认过的数字**——都是 agent 自己报的。没有实时曲线：agent 的存储只在一步完成时才写 token，插件拿不到流式数据，画出来的曲线只能是估算（原因见「为什么没有实时曲线」）。

## 界面截图

![实时会话](assets/screenshot-live.png)

| 按步速率 | 多模型分账 |
| --- | --- |
| ![按步速率](assets/screenshot-steps.png) | ![多模型分账](assets/screenshot-models.png) |

| 定价配置 | 浅色主题 |
| --- | --- |
| ![定价配置](assets/screenshot-pricing.png) | ![浅色主题](assets/screenshot-light.png) |

> 截图是 Orca 里的实拍（`orca plugin shot`），不是效果图：数字来自当时正在跑的会话。

## 界面结构

```
┌──────────────────────────────────────────────┐
│ OPENCODE · minimax-cn/MiniMax-M3.1-Flash  ●  │ ← agent + 模型 + 状态点（呼吸光晕）
│                                              │
│ 7.35  t/s                        ← 头条（实测）│
│ Orca 插件资料准备                            │
│ last completed step · 7.35 t/s · 5.4s ·      │ ← 最新一步的完整信息
│ in 443 · out 247 · think 31 · cache 128k     │
│                                              │
│ Steps                   381 · avg 39.4 t/s    │ ← 最新 4 步明细
│ ▂▃▅▂▇▃▁▄▆▂▃▅▇▂▁▃▅  ← 每步速率柱状图          │   （最新一步用头条的配色标出）
│ 19:29:10  39.7 t/s  in 443 · out 247 · 6.2s  │   鼠标悬停看每一步详情
│ 19:28:59  40.8 t/s  in 295 · out 273 · 6.7s  │
│ ──────────────────────────────────────────── │
│ Session details                              │
│ IN 1.65M   OUT 229k   THINK 174k   CACHE 132.77M │
│ TOTAL 134.82M   TTFT 6.7s   API ≥$2.82   BILLED $2.82 │
│ cache hit 99% · 280 msgs · billed recorded    │
│ ──────────────────────────────────────────── │
│ ▸ 3 models                     ← 多模型分账    │
│ Pricing        models.dev 2026-11-30          │ ← 官方价默认
│ API value ≥ $2.82        billed $2.82         │
│ [Configure prices]                            │
│ ──────────────────────────────────────────── │
│ ▸ All agents (2)               ← 其他会话     │
└──────────────────────────────────────────────┘
```

- **头条 = 最新一步**：优先显示**最近一个完成步骤的实测速率**（tokens ÷ 流式时长），下面一行把这一步摊开写全：速率 · 耗时 · in·out·think·cache 令牌。没有单步速率时显示按 token 增量测算的实时估算值。
- **Steps 在最上面**：最近 40 步的速率柱状图 + **最新 4 步**明细（时间 / 实测速率 / in·out·think·cache 令牌 / 时长），令牌与耗时均来自 agent 自己报的字段，速率由完整生成 token 数除以耗时计算。
  - 明细**不含最新一步**——它在最上面的头条里，重复一遍没有意义。
  - 柱状图里**最新的一根用头条的速率配色标出**（绿色=steady、蓝色=fast、金色=blazing…），一眼能找到头条对应的那一步。
  - **鼠标悬停任意一根柱子**，弹出该步详情：时间、实测速率、in·out·think·cache 令牌、耗时、模型。悬停的柱子会**从基线弹出并发亮**，与详情提示同步；每一步占据图表里的整列，不必精确指到那根细柱。
- **焦点**（`focusSource`）：面板主体始终是**用户当前所在的那个会话**。Orca 没有「哪个 pane 被聚焦」的 API，所以用两个可得信号合成：`agents.list`（只返回**聚焦工作区**的 agents，按状态时刻倒序）限定范围，`agent.status.changed` 事件记录「刚被操作过」的 pane。两者按时间戳合并，活动最新的那个胜出——**仍在 working 的旧会话不会压过你刚切过去的会话**。
  - 切工作区：`agents.list` 的成员变了，面板随之切换，旧工作区的 pane 不再霸占。
  - 被 `agents.list` 点名的会话会**按 id 单独补查**（`opencodeSessions(db, extraIds)` 等），即使它比「最近 40 个会话」更旧也照样读到——否则老会话会因为 LIMIT 截断而查不到。
  - Orca Host API 可能直接返回 agent 原生 id，Pi 的 `agents.list` 也可能返回 transcript 路径；worker 会把 Pi 路径归一为文件名 UUID。若 Host API 返回 Orca id，则再从当前 Orca profile 的 `agent-session-domain.db` 读取只读映射。补查、合并和焦点选择同时匹配会话 id 与 `nativeSessionId`。
- **手动选择**：标题下方的会话下拉框可以指定要看哪个会话（`OpenCode · 当前工作` 这样列出全部）。选中后该会话一直作为面板主体，**压过 Orca 的自动选择**；点「Auto」交还给 Orca。
  - 协议新增 `monitor.select` 请求：`{ sessionId: string | null }`，worker 记为 `pinnedSessionId`。
  - 手动选的会话同样按 id 补查，且**不受 idle 过滤影响**（否则选了也会被丢掉）。
- **状态点**：streaming 绿（呼吸）、blocked/waiting 橙（断续）、idle 灰。

## 为什么没有实时曲线

我们试过，做不出来——不是不想。agent 的存储只在**一步完成时**才写 token：

| 尝试 | 结果 |
| --- | --- |
| opencode v2 的 `session_part` 流式文本 | 消息进行中只有 tool part，文本在完成时才写 |
| opencode 的 `event` 表（事件流） | 0 行，没落盘 |
| `~/.local/share/opencode/storage` 实时会话文件 | 无（v2 只用 DB） |
| `http://127.0.0.1:28894/api/event`（SSE） | 401，那是别的实例；Orca 的 opencode2 是 `serve --stdio`（ACP over stdio） |

参考项目（OpenChamber）能画出每 250ms 抖动的连续曲线，是因为它**连着 opencode 的事件流**，能数流式字符。Orca 的插件拿不到那条流，所以曲线上的「步与步之间」只能是估算值——画出来就是假的。

所以：**曲线去掉，按步统计提到最上面**。头条用最近完成步骤的实测速率（这是最新的、确认的数字），步骤柱状图 + 步骤行给出每一步的实测速率/时长/token，会话总量、TTFT、成本都是 agent 自己报的。一条曲线都拿不到数据源的地方，就没有曲线。

## 为什么是 HTML 面板

组件面板（`ui: "components"`）只有 Box/Text 等语义组件；HTML 面板能用 SVG 画步骤柱状图、能完全跟随主题。Orca 会把主题以 `--orca-*` CSS 变量注入 frame，并在 `<html>` 上放 `light`/`dark` class（见 `src/panel.html`）。

> 注意两点：① 所有类名/ID 都加了 `atm-` 前缀——frame 里还有 Orca 自己的基础样式表，短类名（`.title`/`.grid`）会撞车；② 页面底色显式用 `var(--orca-background)`，否则截图/嵌入时会浮在白底上。

## 为什么它不卡

面板**只建一次外壳**，之后每个快照只就地更新变化的节点：只有换了主体会话才重建 DOM；步骤列表和统计格按签名比对，内容没变就不重建。第一版每 1.5s 整页 `innerHTML` 重建，滚动位置和动画全丢，看起来一顿一顿——现在没有了。

### fastPoll 开关

设置里的 **Fast sampling**：worker 改成每 **250ms** 采样一次（默认 750ms），新步骤/新数字最快 250ms 就出现在面板上。代价是读取频率四倍；opencode 每次 SQLite 聚合约 3–6ms，pi/omp 只读取 transcript 新增的字节。

## 数据来源

```
opencode/opencode2  ~/.local/share/opencode/opencode.db (SQLite)
  session_message(assistant): 逐步 tokens{input,output,reasoning,cache} + model + time{created,firstToken,streamed,completed}
  session_v2: 会话标题/模型/成本；其 token 列只在 opencode 落盘时更新，故只作无消息会话的后备
pi                  ~/.pi/agent/sessions/**/*.jsonl
  逐条 assistant 消息带 usage{input,output,cacheRead,cacheWrite,cost}、model、timestamp
omp                 ~/.omp/agent/sessions/*/*.jsonl
  文件名 UUID = session id；assistant 消息带 usage/cost/model/provider/durationMs
  排除 toolResult 与后台 model_usage；不读滞后数小时的 stats.db
Orca Host API       其他 agent（claude/codex/gemini…）的会话历史 + 工作区/branch/运行状态
Orca session DB     $ORCA_USER_DATA_PATH/agent-session-domain.db（只读）
  agent_session_records: Orca session_id → providerHandleChain 最后一个原生 nativeId/sessionId/threadId
```

- **统计口径**：opencode 的总量由**消息行实时聚合**（SQL `json_extract` 求和，2–6 ms），一轮对话进行中数字也在动；会话表列仅作无消息会话的后备。pi/omp 直接从 JSONL 的 assistant usage 求和；omp 增量读取新增字节，并重读固定宽度标题头。
- **速度**：各源原生累计生成 token（opencode/pi 用 output+reasoning，omp 用 output）在 `speedWindowMs` 窗口内差分。pi/omp 的 usage 只在消息写入时更新，因此在两次写入之间保持最近一次实测速率，超过 `speedWindowMs` 没有新增 token 才归零；头条优先显示最近完成步骤的实测速率，没有单步速率时显示该实时估算值并标注 `live estimate`。pi 单步速率按 agent 报告的 `durationMs` 与完整生成 token 数计算；omp 单步速率与 OMP 一致：`output * 1000 / duration`，不把 TTFT 从分母扣除。
- **per-step**：只对焦点会话读取（opencode 消息级、pi usage 条目、omp assistant 消息），其他源为空时显示提示。
- **多模型分账**：每步带模型名 → 面板给出「N models」展开表（步数、步占比/令牌占比、cache 命中率、平均速率、消耗）；只有一种模型时不显示。omp 的裸 model id 会补上 provider。
- **TTFT / cache hit**：opencode 用消息级 firstToken-created，omp 用消息 `ttft`；pi 无时序时显示 —。
- **成本**：源自带 cost（opencode session 列、pi usage.cost、omp usage.cost.total），无则按步求和或显示 —。
- **合并规则**：Orca Host API 的 session id 可能是 Orca id，也可能是 agent 原生 id；Pi pane 还可能返回 transcript 路径。worker 先把 Pi 路径归一为文件名 UUID，再在需要时从 Orca session DB 读取只读映射，把原生用量合并到 Host 会话行；面板、选择与 resume 使用 Host API 的会话 id，opencode 的步骤/模型查询使用保留的 `nativeSessionId`。焦点和 pane 状态同时匹配会话 id 与 `nativeSessionId`；映射不可用时回退到相同 id 合并，只有一侧有的会话各自显示，不会互相吞掉。
- **常驻**：manifest 声明 statusBarItems，插件启用即启动 worker；状态栏显示「焦点 agent + 速率」（如 `OpenCode 142 t/s`）。

## 定价：官方价默认，可手填可导入

面板底部的 **Pricing** 区块：

- **API value**：按官方挂牌价折算的「这批 token 值多少」（反事实数字，不是花费）
- **billed**：agent 自己记的实付（订阅制通常是 $0.0000）
- 「Configure prices」打开配置表单

### 默认价格：只收模型原厂

`src/price-book.ts` 是 models.dev 的官方挂牌价快照（MIT），由 `node scripts/sync-prices.mjs` 生成，随插件提交，作为离线后备。发布脚本与面板手动同步共用同一个原厂过滤器；运行时不会自动联网，只有点击 **Sync models.dev** 才拉取最新价格。

**只包含模型原厂自己的 API 价格**——OpenAI、Anthropic、Google、Moonshot/Kimi、DeepSeek、Mistral、智谱、MiniMax、StepFun、xAI、Meta、Cohere、阿里 Qwen、字节系等 20 家。第三方云与转售商（OpenRouter、Bedrock、Vertex、Azure、各类 coding plan / token plan）**一律不收**：它们卖别家模型时按自己的价卖，而「token 的价格」应该是模型原厂的定价。平台里挂的别家模型条目也按品牌词剔除（`alibaba-cn/deepseek-r1` 这种平台价不要，回落到 `deepseek/deepseek-r1` 的原厂价）。

当前快照：**219 个模型 / 20 家厂商 / 26 KB**（日期标在 Pricing 区块标题旁）。

### 价格匹配顺序

1. 你自己设的覆盖值（override）
2. 官方价格本里的 `provider/model` 精确匹配
3. 去掉厂商前缀后的裸 id（`minimax-cn/MiniMax-M3.1-Flash` → `minimax/MiniMax-M3.1-Flash`）
4. 家族名（`claude-sonnet` → 该家族最新款）

匹配不到就显示「no published rate」，该会话的 API value 前缀 `≥`（是下限，不是全价）。

### 配置入口（面板内）

| 能力 | 说明 |
| --- | --- |
| 同步官方价 | **Sync models.dev** 按需拉取最新原厂价；成功立即重算 API value / 模型分账 / 搜索，失败保留当前价格本并显示错误 |
| 搜索官方价 | 输入模型名/家族名，列出官方四档费率，点一下填入表单 |
| 手填 | 模型 id + input/output/cache read/cache write（每 1M token 的美元价） |
| 覆盖表 | 已保存的覆盖值列表，可单个删除 |
| 导入 | 粘贴或选择 JSON 文件；两种格式都认：`{"p/m":[in,out,cr,cw]}` 或 `{"p/m":{"input":1,...}}` |
| 导出 | 复制你的覆盖值 JSON 到剪贴板 |

覆盖值存在插件自己的 storage（`storage:own`）里，跨会话、跨重启保留；官方价格本永不被覆盖值改动。

手动同步成功后的官方快照也存于 `storage:own` 的 `prices.official.v1`，下次打开直接使用；该缓存缺失或损坏时回退到随插件提交的 `src/price-book.ts`。同步失败不会清空旧缓存，个人覆盖值始终优先于官方价，导入 / 导出行为不变。

> 表单打开时面板暂停实时刷新（免得打字被打断），关掉即恢复。

## 文件结构

```
orca-plugin.json          清单：worker + HTML 面板 + 事件 + 状态栏 + 11 项设置
assets/                   插件页与 README 的图片：图标 / 封面 / 五张实拍截图
src/worker.ts             轮询调度、合并、速度差分、焦点选择、状态栏
src/protocol.ts           面板 ↔ worker 契约（MonitorSnapshot / StepStat / ModelUsage）
src/panel.html            面板页面：主题化 CSS + 步骤柱状图骨架
src/panel.ts              面板控制器：取数、就地更新、定价配置、主题跟随
src/stats.ts              格式化 + 速率分档 + 按模型分组，可单测
src/speed.ts              速度采样、写入间隙保持与超时归零，可单测
src/panel-steps.ts        步骤柱状图（最新一步标出，每一步独占一列可悬停）+ 最新 4 步明细 + 悬停详情 HTML，可单测
src/pricing.ts            价格解析（官方本 + 覆盖值）与 API value 计算，可单测
src/price-book.ts         生成物：models.dev 原厂挂牌价快照（勿手改）
scripts/sync-prices.mjs   重新生成价格本：node scripts/sync-prices.mjs
src/sources/types.ts      RawSession / ModelUsage 统一行模型 + normalizeAgent
src/sources/opencode.ts   opencode.db 会话 + 焦点会话的 steps/modelUsage
src/sources/pi.ts         pi JSONL 解析（mtime/size 缓存）+ steps/modelUsage
src/sources/omp.ts        omp JSONL 增量读取 + 会话聚合/steps/modelUsage
src/sources/orca.ts       只读 Orca session DB，映射 Orca id → agent 原生 id
src/stats.test.ts         格式化/分档/模型分组测试
src/speed.test.ts         速度采样、写入间隙保持与超时归零测试
src/panel-steps.test.ts   步骤图与明细渲染测试
src/pricing.test.ts       定价解析与 API value 测试
src/sources/sources.test.ts  Orca 映射 + 三个 agent 源的 fixture 测试（含 steps）
src/node-builtins.d.ts    Node 内置模块极简声明（tsc 用）
```

## 设置

| key | 默认 | 说明 |
| --- | --- | --- |
| `pollIntervalMs` | 750 | 轮询间隔（500–60000 ms；越小更新越及时，也越吃 CPU） |
| `fastPoll` | false | 打开则固定 250ms 采样（更新更及时，读得更勤） |
| `speedWindowMs` | 15000 | 速度计算窗口 |
| `maxSessions` | 50 | Host API 历史读取条数 |
| `idleAfterMs` | 600000 | 无更新多久后从列表移除（0 = 不移除） |
| `showIdle` | true | 显示空闲会话（最近 1 分钟更新过的总会显示） |
| `showStatusBar` | true | 状态栏读数 |
| `opencodeDbPath` / `piSessionsDir` / `ompSessionsDir` | 空 = 默认位置 | 自定义数据源路径（也用于测试隔离）；omp 指向 sessions 目录 |
| `orcaSessionDbPath` | 空 = 当前 Orca profile | 自定义 Orca `agent-session-domain.db` 路径；只读，用于 Orca id → 原生 id 映射 |

## 开发命令

```powershell
orca plugin dev load .        # 加载为开发插件（一次审批）
orca plugin dev watch .       # 修改即重载 + 日志
orca plugin test .            # 60 个测试 / 8 个测试文件（worker、pricing、panel、stats、speed、数据源）
orca plugin check .           # 校验清单与权限
npx --yes --package typescript tsc -p .
orca plugin shot local.agent-token-monitor --panel monitor --theme dark --out shot.png
```

> `orca plugin test` 的输出请重定向到文件再看（PowerShell 管道会缓冲到进程结束才输出）。
> 改了插件源码后，Orca 会自动重载；若状态栏/请求报 `plugin is not enabled with current consent`，
> 执行 `orca plugin enable local.agent-token-monitor` 或 `orca plugin restart local.agent-token-monitor`。

## 插件页图片

`orca-plugin.json` 的 `icon` / `cover` / `screenshots` 指向 `assets/`：

| 文件 | 规格 | 内容 |
| --- | --- | --- |
| `assets/icon.png` | 256×256 | 插件图标：仪表盘 + 速率柱 |
| `assets/cover.png` | 1600×1000 | 插件页封面：一句定位 + 面板实拍 |
| `assets/screenshot-live.png` | 1280×800 | 实时会话（跟随当前 pane） |
| `assets/screenshot-steps.png` | 1280×800 | 按步速率柱状图 + 最新 4 步 |
| `assets/screenshot-models.png` | 1280×800 | 多模型分账 + 所有 agent |
| `assets/screenshot-pricing.png` | 1280×800 | 定价配置（官方价 / 手填 / 导入导出） |
| `assets/screenshot-light.png` | 1280×800 | 浅色主题 |

尺寸是目录的硬门槛：图标 ≥128×128、封面 ≥800×500、截图 ≥1280×800，截图合计 ≤8MB、每张 ≤1.5MB。改完图要重跑 `orca plugin validate .`。截图全部是 Orca 里的**实拍**（`orca plugin shot`），不是效果图——重拍方法见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 扩展点

**接入新 agent**：新建 `src/sources/<agent>.ts`，导出 `xxxSessions(): Promise<RawSession[]>` 和（可选）`xxxSteps(session, limit): Promise<StepStat[]>`，在 `worker.ts` 的 `collectNative()` 与 `stepsFor()` 各加一个分支。差分、焦点、统计格、per-step 图、模型分账全部自动继承。

**其他方向**：子代理树（opencode 的 `session.parent_id`）、导出快照、按时段/阶梯价计价。

## 更新日志与开发规则

- 版本变更：[CHANGELOG.zh-CN.md](./CHANGELOG.zh-CN.md) · [English](./CHANGELOG.md)
- 开发约定与发布流程：[CONTRIBUTING.zh-CN.md](./CONTRIBUTING.zh-CN.md) · [English](./CONTRIBUTING.md)
