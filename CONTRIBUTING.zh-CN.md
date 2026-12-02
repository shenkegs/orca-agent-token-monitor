# 开发规则

> 中文 | [English](CONTRIBUTING.md)

本文件是 Agent Token Monitor 的开发约定：红线、面板规范、新增功能的做法、版本与发布流程。以后加功能、修 bug、发版都按这个来。

## 1. 项目红线（任何功能都不得破坏）

1. **只显示 agent 确认的数字。** 没有数据源的指标不画、不估算、不插值成「实时曲线」。最新可得的实测数据放在最显眼处（设计上由「按步统计」承担）。
2. **数据源只读。** 对 `opencode.db`、pi / omp 的 JSONL 只做 SELECT / 只读打开：不写入、不加锁、不 vacuum、不改 mtime 语义。
3. **定价只用模型原厂挂牌价。** 第三方云 / 转售商（OpenRouter、Bedrock、Vertex、Azure、各类 plan）不进 `price-book.ts`；平台名下挂的别家模型条目按品牌词剔除，回落原厂。`src/price-book.ts` 是生成物，**永不手改**——改 `scripts/sync-prices.mjs` 再重跑。
4. **能力最小化。** 能在现有 4 个 capability（`settings:own`、`storage:own`、`agent:read`、`history:read`）与 `trusted-worker` 内解决的，不加新权限——每加一项，**所有已装用户都要重新审批**。
5. **不默认联网。** 插件运行时与测试不自动 / 后台访问网络；唯一例外是用户明确点击 **Sync models.dev** 时按需拉取官方价，价格本仍随包分发作为离线后备。

## 2. 面板 UI 规则（HTML frame 的特殊性，踩过的坑不要再踩）

- 所有类名 / ID 加 `atm-` 前缀：frame 里还有 Orca 自己的基础样式表，短类名（`.title`、`.grid`）会撞车。
- 页面底色显式写 `var(--orca-background)`；`<html>` 上的 `light` / `dark` class 决定主题。
- **外壳只建一次**，快照到达时就地更新节点；列表类按内容签名比对，签名没变不重建。禁止整页 `innerHTML` 重建（会丢滚动位置、CSS 动画和悬停状态，看起来一顿一顿）。
- 若以后加图表：横轴用**固定网格（点序号）**而不是时间跨度，否则每来一个新样本整条曲线横向缩放；纵轴峰值缓动（系数约 0.1）防尖峰抽搐；新旧值之间用 `requestAnimationFrame` 逐点插值。
- `<details>` / `<summary>` 的原生展开不可靠：`summary` 必须自己绑 click 切换 `parent.open`；动态列表重绘前保存 `open` 状态、重绘后恢复，否则每次快照都会把用户展开的列表收回去。
- 滚动条必须自写 `::-webkit-scrollbar`（8px、圆角、透明 track、隐藏箭头）+ 在 `html.dark` / `html.light` 上设 `color-scheme`，否则暗色主题下是白色粗条。
- 表单打开时**暂停实时刷新**（打字不被打断），关掉即恢复。
- 可选数值字段返回 `null` 而不是 `undefined`（面板 ↔ worker 的 JSON 契约）。

## 3. 协议与兼容

- `src/protocol.ts` 是面板 ↔ worker 契约：**只加不改、不删**。删字段或改语义 = 破坏性变更（见 §5）。
- 设置 key **只加不删不改义**（用户存储和历史版本回退都在用）；worker 对未知 key 要忽略并给新默认值。
- 数据源与 agent 名字符串按源文件实际值匹配；新增别名加分支，不动旧分支。

## 4. 新增功能的标准流程

### 接入一个新 agent

1. 新建 `src/sources/<agent>.ts`，导出 `xxxSessions(): Promise<RawSession[]>` 与（可选）`xxxSteps(session, limit): Promise<StepStat[]>`。只读打开数据文件，错误不外抛——**单源失败不许影响其他源**。
2. `src/worker.ts` 的 `collectNative()` 与 `stepsFor()` 各加一个分支；差分、焦点、统计格、柱状图、模型分账全部自动继承。
3. `src/sources/sources.test.ts` 补 fixture 测试（参考 opencode / pi / omp 的写法）：不存在路径、写了一半的文件、损坏 JSON 都要有断言。
4. 更新**两份 README** 的「数据来源」表与文件结构；CHANGELOG 中英文各记一条。

### 新增设置项

1. `orca-plugin.json` 的 `contributes.settings` 加一项，`default` 必须合理（用户不改也能用）。
2. worker 读值，**两份 README** 的设置表补一行，测默认路径下的行为。
3. 涉及轮询节奏的，注意默认值不能把 CPU 拖高（参考 `fastPoll` 的取舍说明）。

### 新增面板功能

1. **先定协议**（snapshot 新字段或新 request），再改 worker，最后改 panel。
2. worker 侧逻辑放可单测的纯函数（`src/stats.ts` 风格），panel 侧只做渲染。
3. 面板改动必须同时满足 §2 的全部规则，并且遵循「内容没变不重建」。

### 定价相关

- 改价格来源（新增 / 剔除厂商）只动 `scripts/sync-prices.mjs` 与本文档，重跑生成 `price-book.ts`，CHANGELOG 记快照日期。
- 覆盖值 JSON 的两种格式（`{"p/m":[in,out,cr,cw]}` 与对象写法）是**用户数据**：向后兼容，永不改。

## 5. 版本规则（SemVer，0.x 阶段）

| 变更类型 | 版本位 | 例子 |
| --- | --- | --- |
| 新功能 / 新设置项 / 新数据源 / 用户可见行为变化 | minor（0.5 → 0.6） | 接入 Codex JSONL |
| 修 bug、微调文案与样式 | patch（0.5.0 → 0.5.1） | 修空态显示 |
| 协议破坏性变更 / 删设置项 / 提升 `engines.orca` | minor，且 CHANGELOG 注明「最低 Orca X.Y.Z」 | 用到新 host API |
| 1.0 之后：破坏性变更 | major | — |

- 每次发布都要 bump `orca-plugin.json` 的 `version`，并在**同一个提交**里更新 `CHANGELOG.md`——中英文两份都改。
- 发布 = 在 release 提交上打 `vX.Y.Z` tag 并推送。目录锁定的是「tag → commit → contentHash」，**不打新 tag 的 push，用户永远收不到**。
- 提升 `engines.orca` 会把旧版 Orca 用户挡在门外：非必要（用到新 API）不提升，提升了必须写进 CHANGELOG。

## 6. 发布前检查清单（发版必跑，全绿才能 tag）

```powershell
npx --yes --package typescript tsc -p .
orca plugin test .
orca plugin check .
orca plugin validate .
orca plugin shot local.agent-token-monitor --panel monitor --theme dark --out shot.png
```

- `orca plugin test` 输出请重定向到文件再看（PowerShell 管道会缓冲到进程结束）。
- `orca plugin validate .` 是上架 Orca 目录的唯一门槛，含义见 §8。
- 手工回归：面板分别对 opencode / pi / omp 会话各切一遍；light / dark 主题各看一遍；定价表单打开 / 关闭；导入、导出各做一次。


## 7. 提交与文档规则

- commit message：`feat: …` / `fix: …` / `docs: …` / `chore: …`，一句话说清用户可见的变化。
- 行为变了：README（界面 / 数据来源 / 设置 / 文件结构）与 CHANGELOG **两份同步改**，不允许只改代码。
- **文档都是双语的**：`README.md`、`CONTRIBUTING.md`、`CHANGELOG.md` 是英文原文，各有一个中文孪生文档（`README.zh-CN.md`、`CONTRIBUTING.zh-CN.md`、`CHANGELOG.zh-CN.md`）。**每一对都要改**，只改其中一份等于没改；两边的章节顺序保持一致。
- `docs/superpowers/` 下的计划与设计文档是**历史记录**：保留撰写时的语言，不再翻译。
- CHANGELOG 每条用户可见变更记一条，按版本归类为 新增 / 变更 / 修复 / 已知限制；长原因可链接 README，不复制正文。
- 测试数量变了：**两份 README** 开发命令一节里 `orca plugin test` 的数字（当前 60）同步更新。

## 8. 清单与目录限制（上架 Orca 目录的硬门槛）

- 上架方式：**公开 GitHub 仓库 + `orca-plugin` topic + 推送 `vX.Y.Z` tag**。目录**机器校验**通过后进入 **人工 review**：orca.dev 上会显示 “Under review. An Orca maintainer is reviewing this version before it is listed”，审核通过才上架；已上架的旧版本一直可用，不受影响。
- 会被拒：manifest format 1、无 license、二进制文件（可执行 / native module / 压缩包 / 符号链接）、与仓库 owner 不一致的 publisher、fork / 归档仓库 / 无 tag、收费功能。
- 仓库硬限制：插件 ≤ 2,000 文件 / 50 MiB；panel entry ≤ 10 MiB；单个需 Orca 转译的 `.ts` / `.tsx` ≤ 1 MiB（超了拆文件或打包）。
- `orca-plugin.json` 的 `id` 不能以 `orca-` 开头（保留给官方目录）；`publisher` 字段保持省略（`engines.orca` ≥ 1.4.246 即合法，当前 1.4.259）。
- 提交的**每个文件**都会进安装 contentHash 并复制给用户：开发产物（`.orca/`、`.superpowers/`、`node_modules/`）必须在 `.gitignore` 里，新出现的临时文件同样处理。
- 新 capability / 更高 execution profile 会触发全部用户重新审批：发版说明必须写清，能不加就不加。

## 9. 插件页（Orca 目录页）的说明与图片

目录页只有三样东西：**清单里的 `description`**、**`icon` / `cover` / `screenshots`**、**README**。所以：

- `description` 写两句完整的话：**测什么**（按步实测速率、统计格、成本）、**从哪读**（agent 自己的存储，不估算）、**覆盖谁**（opencode / pi / omp / Orca 追踪的 agent）。别写成一句标题。
- 图片**只能是实拍**：`orca plugin shot local.agent-token-monitor --panel monitor --theme dark|light --out <file>` 取原始面板图（浅色主题要先最小化窗口，Orca 才会真的切主题）。**禁止**画效果图、拼数据、把空面板（0 t/s、没有步骤）当截图。
- 原始图是面板自身的尺寸（窄侧栏约 400×716，宽约 1215×716）。合成到成品画布时**只允许缩小或 1:1**，放大就会糊。
- 硬门槛（`orca plugin validate .` 会拒）：图标 ≥128×128 且 ≤256KB；封面 ≥800×500 且 ≤1MB；每张截图 ≥1280×800 且 ≤1.5MB，截图合计 ≤8MB；`alt` 必填且 ≤160 字符。
- 面板 UI 变了（新增区块、改布局、换主题），**截图要一起重拍**——目录页挂着过期截图比没有更糟。

## 附：常用命令

```powershell
orca plugin dev load .          # 加载为开发插件（一次审批）
orca plugin dev watch .         # 修改即重载 + 日志
orca plugin test .              # 跑全部 *.test.ts
orca plugin check .             # 校验清单与权限
orca plugin validate .          # 目录上架门槛（含图片尺寸与 alt 文案）
orca plugin shot local.agent-token-monitor --panel monitor --out shot.png
orca plugin enable local.agent-token-monitor   # 报 "not enabled with current consent" 时
orca plugin restart local.agent-token-monitor  # 重跑 worker 启动逻辑
```
