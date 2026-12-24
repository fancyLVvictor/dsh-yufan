# 鱼饭 · dsh-yufan

鱼饭是一个纯只读的 DeepSeek Harness（DSH）本地计量插件：订阅已提交的会话事件，按单次请求（step）归一 token，再聚合为轮次（turn）与当前会话，并按北京时间峰谷和本地价格表用整数微单位估算金额。除当前会话自身外，它还展示已关联子代理的合计与北京时间今日全部会话的已计量估算，并明确标出无法估价的辅助调用次数。

中文名 **鱼饭**，npm 包名 `dsh-yufan`，Cordis 服务名与导出服务 **`yufan`**（通过 `ctx.provide('yufan', api)` 注册）。

## 调整日志

每次调整后的版本日志位于 [`logs/`](logs/README.md)：当前版本见 [`logs/0.2.2.md`](logs/0.2.2.md)，历史版本见 [`logs/0.2.1.md`](logs/0.2.1.md)、[`logs/0.2.0.md`](logs/0.2.0.md)、[`logs/0.1.0.md`](logs/0.1.0.md)、[`logs/0.1.1.md`](logs/0.1.1.md)、[`logs/0.1.2.md`](logs/0.1.2.md)、[`logs/0.1.3.md`](logs/0.1.3.md)。这些日志记录版本、项目框架、修改文件、验证结果、数据边界和后续 AI 的阅读提示。

## 兼容锚点

- DSH：`0.3.0-rc.4`（Desktop profile 实测，`engines.dsh` 为 `^0.3.0-rc.4`）。
- Schemastery：`3.20.1`，`import z from '@deepseek-ai/schemastery'`。
- 面向 dsh web 与官方 Windows Desktop；Host 只导出 `Config`、`inject`、`apply`。
- Client 构建产物为 `window.__ModuleLoader__.load({ id: 'dsh-yufan', factory(require) { … } })`，运行时只 require 共享基线 `react` 与 `@deepseek-ai/dsh-client-ui-primitives/client`（官方 HoverCard），不打包也不复制官方 UI primitives 源码。

## 只读与无代理边界

鱼饭是纯只读的本地计量与展示辅助工具，**不是网络代理、不是请求中转、不是自动化 agent**。它不能代替用户发起任何模型推理、支付或账号写操作，也不能改写、拦截或转发 DSH 的请求或会话事件。

### 宿主内部只读通道

- Host 只订阅 `ctx.on('session/event')`，并通过 `ctx.sessions.list()`／`ctx.sessions.get()` 读取已提交的 Session 与事件；只提取 usage、模型、turn/step、messageId 等计量字段，不保存消息正文、提示词、工具参数或密钥。
- Host 仅通过 `ctx.webServer.register` 注册两条同源、默认认证的 exact 只读路由：`/yufan/api/snapshot`（返回本插件聚合快照）与 `/yufan/api/events`（SSE 推送同一快照）；不接受任何写 RPC、代发请求、代改账号或执行命令参数。
- `ctx.provide('yufan', api)` 暴露只读计量方法：`ensureSession`、`getSessionUsage`、`getPriceLock`、`isLedgerHealthy`、`version`。
- Client 仅使用 DSH 官方插槽／导航能力：`ctx.slots.inject/register`、`ctx.inject`、`ctx.get('uiSession'|'sidebarRight'|'sidebarRightTabs')`；使用官方 `HoverCard`；不直接读 Session 日志，不读写宿主存储。
- 浏览器端只对同源自身路由发 `GET /yufan/api/snapshot` 与 `EventSource /yufan/api/events`；断线指数退避与重连后的全量快照刷新只访问这两个同源通道，不转发外部 HTTP。

### 明确不具备／禁止的能力

- 不注册 waterfall、middleware、interceptor、请求／响应包装、fetch 劫持、正向／反向代理、本地转发端口或隧道。
- 不调用模型或 agent 服务，不发起 chat/completions、responses、messages 生成、工具调用、自动重试生成、补全、续跑、标题／压缩请求；只被动接收 DSH 已产生的事件。
- 不做充值、支付、退款、下单、订阅、开通服务、改价、改密钥、改账号资料、转账或提现等资金／账号写操作。
- 不使用 `child_process`、动态执行外部命令、远程脚本／插件加载或下载后自动执行；`node:fs` 仅用于本地价格锁 ledger。
- 不做遥测、埋点或第三方崩溃上报；不访问其他插件内部 DOM 或私有样式。
自动化证据：`tests/boundary-audit.test.mjs` 用记录所有顶层访问的 mock `ctx` 验证 apply／卸载只登记 `session/event`、两条只读路由、只读 `yufan` 服务且不接触模型／agent／HTTP 服务能力，并用 Babel AST 检查第一方导入、`ctx.*` 与 `fetch` 调用点。静态检查只覆盖本仓库 `src/`、`client/` 源码，不审计宿主或 DSH 官方组件的内部实现。

## 安装与配置

构建完成后，可在 DSH 的插件页用“添加插件／Add plugin”选择本目录，或由 `plugin_manager` 的 `install_bundle` 以本目录绝对路径安装。

安装后编辑本插件行的 `Config`。所有可调参数均由 Schemastery 校验并在这里取默认值：

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `displayCurrency` | `CNY` | 展示币种代码（3 位大写字母）。只匹配同币种价格表，不做汇率换算 |
| `customPriceTables` | `[]` | 自定义价格表，用于新增模型、币种或价格版本 |
| `panelPosition` | `右下` | 兼容保留的旧浮动布局字段；当前官方停靠布局不使用、不参与定位 |
| `collapsed` | `false` | 兼容保留的旧初始折叠字段；当前由 composer 入口与右侧栏控制展开状态 |

`customPriceTables` 的每项结构：

```text
{
  model: string,                  // 精确模型名
  currency: "CNY",                // 3 位大写币种
  effectiveDate: "YYYY-MM-DD",    // 生效日期
  peak:    { cacheHit, cacheMiss, output },  // 元/百万 token，十进制字符串
  offPeak: { cacheHit, cacheMiss, output }
}
```

价格必须是大于等于零的十进制字符串（最多 6 位小数），不要填数字字面量。自定义表与内置表同 `model + currency + effectiveDate` 时覆盖内置条目。

## 数据口径

### 实时事件

- Host 监听 Cordis 事件 `session/event(session, event)`。
- `assistant/message` 的载荷在 `event.data`：`{ turn, step, message, stream, usage?, interrupted? }`；模型来自身份字段 `message.source.provider` 与 `message.source.model`，消息 ID 为 `message.id`，usage 在 `event.data.usage`。
- `assistant/attempt` 只保留 `{ turn, step, stream }`；在 `stream` 末尾的 `chunk.type === 'finish'` 读取 `reason.kind`，区分 `error`（失败）、`aborted`（取消）与其他。失败 attempt 不计 token、不计成功请求数。
- 只有已提交 `assistant/message` 且其 `event.data.usage` 有效的结果才计入 token。会话标题的 `session/title-llm-request`、联网搜索的 `web/deepseek-search-llm-request`、`llm/retry` 调度记录没有可用的响应 usage，**不按 prompt 长度、消息数或 maxTokens 估算 token**；成功重试若最终提交了 `assistant/message`，按该消息的 usage 正常计入。前两类事件会按会话与北京时间日期计数并显示为“未计入金额的辅助调用”，只提供次数，不伪造 token 或金额。
- 只对 `session.isOwnSeq` 为真的事件计数，并按 `inheritedEventCount` 回退；`session/end-seed { inherited: true }` 会清理临时 step 计时。fork 的继承种子历史不重复计入子会话。
- 以事件键与 `messageId` 双重去重；`usage` 缺失或非法时仍记录已提交请求数，但标记“未报告 usage”，不会伪造为 0 后仍当作完整合计。
- 每个请求起点的 `step/start` 时刻作为峰谷判定与价格版本匹配的“请求发生时刻”；平均 tok/s 只统计有正耗时且有 usage 的成功步骤。
- 同一事件在重放与实时回调中按序号去重；`turn`、`step` 序号与 `turn/end` 的归属来自已提交事件；金额来自本次请求首次观察时锁定的价格，不因后续轮次或重放改变。

未报告用量提示是数据源说明而非故障。`unreportedUsageCount > 0` 时，用量卡以 11px 显示：“N 次请求未返回用量（常见于标题生成、上下文压缩或被中断的请求），未计入合计；不影响已统计请求的准确性。”当前 DSH 主题没有 `--dsw-alias-label-tertiary`，因此使用 `--dsw-alias-label-secondary`；不会估算或补造这些缺失 token。

### 覆盖范围与已知边界

- “本轮”和“本会话”两张卡仍只统计当前 `sessionId` 自身。快照额外提供可选的 `related`：当前会话加上 DSH 明确标记为 `origin: "subagent"` 且 `parentSession` 指向它的后代会话（可多层）。只有存在这样的子代理时才显示“含子代理合计”。普通 forks、`side`、`rewind` 或其他 `parentSession` 关系不会当作子代理并入。
- 子代理归属只来自 `ctx.sessions.list()`／会话事件所带 DSH `Session.header` 的 `origin` 与 `parentSession`，不按 cwd、模型、时间或路径猜测。插件启动时 seed 当时仍在内存中的 Session 并随事件记录后续出现的子 Session；**未加载、已归档或已释放且没有被本 Host 观察到的子 Session 不会回填**，所以“含子代理合计”是当前实例已知范围的保守合计。
- 已完成子 Agent 的账本条目按自己的 Session id 保存；`related` 只是读取快照时把这些已锁价步骤合并求和，不迁移或改写 ledger。子代理列表与合计可在快照间变化，不能替代官方账单。
- 快照额外提供可选的 `today`：按当前北京时间日期读取本机 `ledger.json` 中所有会话的价格锁，按当前展示币种汇总已定价金额并统计覆盖会话数、价格锁数和待配置数。它只包含本机已有价格锁的 `assistant/message` 步骤，不包含没有价格锁的辅助调用，也不代表 DeepSeek 官方今日扣费。
- `auxiliary.session` 与 `auxiliary.today` 分别给出当前会话累计、已知会话当日合计的 `web/deepseek-search-llm-request` 与 `session/title-llm-request` 次数。这些事件没有响应 usage，不能转换为 token 或金额；`llm/retry` 与 `assistant/attempt` 仍不贡献 token 或成功请求数。服务端搜索辅助调用由 DSH 独立发起，实际账单可能包含其输入／输出 token，因此实际扣费可以高于鱼饭估算。

### 动作行（TurnBadge）口径

- 官方 `conversation.chat.assistant-actions` 由 `TurnTailNodeView` 在一个 **finalized turn 的 `closing.finalNode.messageId`** 处挂载一次（DSH 0.3.0-rc.4 源码）；中间 assistant step 不会各自挂载这个插槽，因此不会把同一 turn 的总计重复贴到每个中间步骤。
- `messageId` 先解析到 `stepsByMessageId` 中的请求，再按 `step.turn`（新快照优先使用 Host 生成的 `turnByMessageId`）找到 `TurnView`，主数字和金额显示 **turn 汇总**：`鱼饭 本轮 x.xx万 token · ¥x.xx 估算`。`formatTokensInWan` 在 `>= 10000` 时用整数百分之一“万”四舍五入并保留两位小数，低于 10000 保留原始整数；`formatMicrosAsMoneyShort` 用 BigInt 从微元四舍五入到整数分，正数但不足一分显示 `<¥0.01`，完整精确金额仍由 `formatMicrosAsMoney` 保留。
- 视觉上只保留短“估算”标识；完整文案“金额为本地价格锁估算，以官方账单为准。”仍在 `aria-label`、屏幕阅读器描述与悬浮详情中。动作行不再用原生 `title` 提供详情，也不再重复显示轮次请求数和最后一次请求。
- 鼠标悬停或 Tab 聚焦时，用官方共享基线的 `HoverCard`（inline）显示详情：轮次编号、模型请求数、本轮精确总 token、精确六位小数金额、未命中输入／缓存读取／缓存写入／输出四个 token 桶、存在的未报告 usage／失败／取消或中断／其他异常次数、最后一次请求的精确 token 与金额、partial／unpriced 说明和完整免责声明。该组件由 DSH 的 UI primitives 提供，内部自行 portal 与管理定位；鱼饭没有新增 Portal、手工 fixed 坐标、拖拽或视口偏移，也没有改宿主容器 CSS。
- 金额状态为 `priced` 显示完整轮次估算（短格式两位小数）；`partial` 显示“已计 ¥x.xx（部分待配置）”；`unpriced`/`empty` 只显示“待配置”或“未报告 usage”，不会把已定价子集当作完整轮次金额。若存在未报告 usage 请求，可见文字会注明未计入的次数。
- 同一 `messageId` 若映射到多个 step/轮次，`turnByMessageId` 记为 `null`，动作行显示“计量归属不明确”，不依赖 `stepsByMessageId` 后写覆盖。旧快照没有 `turnByMessageId` 时按 `step.turn` 回退；找不到所属 turn 时只显示单步并明确标注“单次请求”。

### 互斥桶归一

DSH 0.3.0-rc.4 的原生 `TokenUsage` 是互斥桶：原生 `inputTokens` 仅含未命中缓存输入。`src/normalizer.ts` 统一转为计费口径：

- `inputTokens` = 原生 `inputTokens + cacheReadTokens + cacheWriteTokens`（总输入）
- `cacheReadTokens`、`cacheWriteTokens` 保留为总输入内的子集
- `totalTokens` = 归一 `inputTokens + outputTokens`
- 官方另给的 `totalTokens` 只保存在 `reportedTotalTokens` 供备查，不参与计价

三级聚合为 step → turn → session，分别维护四桶 token、总 token、请求数、失败／取消／其他 attempt 数、未报告 usage 数与耗时。

## 计价

公式（价格单位：元/百万 token）：

```text
金额（微元）≈ cacheReadTokens × 命中价
           +（归一 inputTokens − cacheReadTokens）× 未命中价
           + outputTokens × 输出价
```

- `cacheWriteTokens` 已包含在归一总输入中，不单列价、不重复计价。
- 全程使用 BigInt 整数微元（1e-6 元）；每个计价分项按四舍五入转成整数微元后相加，展示层再用 BigInt 转成带币种的金额。没有浮点金额累加。
- 默认具体价格表只存在于 `src/pricing.defaults.ts`，内置表 `currency` 为 `CNY`、`effectiveDate` 为 `2026-12-18`。2026-12-18 人工核实的官方单价见下文「非 Token 计费项与多模态/联网口径」。
- 峰谷按北京时间（Asia/Shanghai）：周一至周五、且不是官方放假日期，09:00–12:00 与 14:00–18:00 为高峰；其余时间为空闲（含周末与法定节假日全天）。
- 节假日表来自国务院办公厅年度通知，覆盖 2024–2027 年放假调休日期范围：
  - [2024 年通知](https://www.gov.cn/gongbao/2023/issue_10806/202311/content_6913823.html)
  - [2025 年通知](https://www.gov.cn/gongbao/2024/issue_11726/202411/content_6989767.html)
  - [2026 年通知](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm)
  - [2027 年通知](https://www.gov.cn/zhengce/content/202611/content_7085101.htm)
- 未知模型、无匹配币种、早于最早生效日、无效 usage／时间、或年份超出节假日表覆盖范围时，保留 token，金额显示“待配置”；不换汇、不套用其他模型、不假设未列出的节假日。
- 模型匹配仅做 trim 与 ASCII 小写；仅当事件 model 精确匹配已确认旧别名 `deepseek-v4-flash`／`deepseek-v4-flash-vision-exp` 时，才在原始模型查无价目后按 canonical `deepseek-flash` 价目兜底。不按前缀、版本号或展示名推断未知模型；用户显式定义旧别名价格表时优先使用该表，未命中保持 `unknown-model` 不估价。历史价格锁不重算、不迁移。

### 价格版本锁定

- 新增 `assistant/message` 首次落账时按当前请求时间匹配价格版本并生成价格决定；随后把该决定写入 Host 本地账本。
- 账本默认路径 `$DSH_PROFILE_DIR/yufan/ledger.json`；无 profile 目录时回退到 `$DSH_HOME/yufan/ledger.json` 或 `~/.dsh/yufan/ledger.json`。高级/测试场景可用环境变量 `DSH_YUFAN_LEDGER_PATH` 覆盖路径。
- 账本以稳定键 `sessionId:assistant:seq` 保存价格版本、生效日期、原始单价、微元分项、金额及无法计价原因。它不保存密钥、消息内容或 prompt。
- 后续调价、重启、重放都复用已有锁；旧请求不重算。无法计价的结果（如未知模型）也锁定为待配置；尚未确定的价格不会用后来的表 retroactively 改写。
- 账本写入采用临时文件 + 原子重命名；写入失败则回滚内存条目，不显示未持久化的锁定。读到损坏或未知格式账本时进入只读降级，保留原文件，不覆盖历史。

## 非 Token 计费项与多模态/联网口径（2026-12-18 核实）

以下为人工核实的官方计费口径记录，不改变当前采集与计价实现。

### 1. 模型 token 价格与峰谷

- `deepseek-flash`：空闲 **0.02 / 1 / 4**、高峰 **0.04 / 2 / 8**（缓存命中／缓存未命中／输出，元每百万 token）。
- `deepseek-v4-pro`：空闲 **0.15 / 4.5 / 13.5**、高峰 **0.30 / 9 / 27**（缓存命中／缓存未命中／输出，元每百万 token）。
- 高峰为北京时间周一至周五且不含中国法定节假日的 **9:00–12:00、14:00–18:00**，与内置 `calendar` 一致。

### 2. 联网与抓取

- 自北京时间 **2026-11-18 12:00** 起，模型调用链路中的服务端搜索、网页抓取工具调用本身不按次计费；返回内容拼入上下文后按模型 token 计费。DeepSeek Harness 的“网页搜索提供方=DeepSeek 服务端搜索/自动”属于该范围。
- 因此鱼饭只按会话 `usage` 统计这些上下文 token，不根据 `web_search`／抓取工具事件按次计价。
- 仅独立的 Search API、Fetch API 按 **5 元／1000 次成功请求**计费；鱼饭不调用这两个独立 API，也不得在未核实 DSH 实际调用独立计费 API 前新增按次计费。

### 3. 图片／文件／语音

- 图片等多模态 token 以模型返回的 `usage` 为准；离线 tokenizer 或尺寸计算器仅为估算。
- OCR、文件解析、TTS、ASR 等独立 API 不在当前会话 `usage` 采集范围，鱼饭不估价、不补造。

### 4. 模型版本

- `deepseek-flash` 当前由 `DeepSeek-V4.1-Flash-1214` 提供；`deepseek-v4-pro` 为 `DeepSeek-V4-Pro-0813`。
- API 请求模型名与事件中的 `model` 仍以 DSH 实际上报为准。

## Web UI

当前布局不再使用 `shell.overlay`、Portal 到 `document.body`、`position: fixed` 或自定义拖拽；不再把鱼饭做成独立悬浮窗。详情完全是对话框会话布局的一部分。

Client 入口在 `client/index.tsx`，按官方插槽契约分三层：

- `conversation.composer.dock`（`list`、`scope: session`）→ `id: "yufan.dock"`（`order: 20`）
  - 官方 `InputBar` 的 `.dock` 是无换行的 flex 状态行，同时容纳原生 activity、usage 与上下文用量触发器；可用宽度会被这些原生统计项占用。因此鱼饭入口只保留 **“鱼饭 + 实时状态点 + 明细”** 短按钮，不在底部常驻 token、金额或长摘要，避免任何被压缩后仍溢出的文字。
  - 短入口直接参与 composer 的文档流布局，不进入原生标题栏、不会被窗口按钮覆盖，也不会占用原生上下文百分比触发器的布局单元。
  - 用 slot 注入的 `sessionId`（缺失时回退到官方 `uiSession` 当前主会话绑定）；没有活跃会话显示“等待会话”，不猜会话。
  - 完整指标（本轮/会话 token、金额、模型、峰谷、每轮明细）全部放在右侧栏 `YufanSidePanel`；仅通过标题与 `aria-label` 提供入口状态，不再以视觉上压缩的长文本撑开状态行。
  - 点击调用官方 `ctx.sidebarRight.openTab("yufan")`，打开或聚焦右侧栏的鱼饭标签页；重复打开不会创建重复标签。
- `sidebar.right.pane.tab`（`keyed`、`scope: session`）→ `key: "dsh-yufan"`
  - 详情正文完整交给官方右侧栏的 DockKit 面板；宽高由右侧栏/宿主 flex 容器决定，不读写视口坐标，不使用 Portal/fixed。
  - 通过官方 `ctx.sidebarRightTabs.register({ id: "dsh-yufan", kind: "yufan", title, guide })` 注册页面类型；正文使用 `sidebar.right.pane.tab` 的标准 `useTabInfo()` 注入。
  - 组件根节点使用 `flex: 1 1 auto; height: 100%; min-height: 0; overflow: hidden`，仅内容 body 设置 `overflow-y: auto`；长明细不会撑破对话框，也不会出现面板内层独立列表滚动条。
  - 含“本轮”“本会话”两张卡片（自适应换行）：未命中输入（含缓存写入）、缓存命中、输出的 token 与金额，模型名、峰谷标记、请求数、失败／取消次数、平均 tok/s、总输入与缓存写入说明。“本会话”明确标注为仅当前会话自身。
  - 差异说明区：有关联子代理时显示“含子代理合计”；有账本记录时显示“今日已计量（全部会话）”；存在无 usage 的辅助调用时显示本会话与今日的次数警告。旧快照没有这些可选字段时不显示该区域。
  - 另有倒序每轮明细（最新在前）。
  - 面板头部显示实时/离线快照状态，并提供“收起”（调用官方 `sidebarRight.toggleExpanded()` 折叠侧栏但保留标签）与“关闭”（调用官方 `tab.actions.close()`）。按 `Esc` 或点击“关闭”后，焦点回到 composer dock 的鱼饭入口；再次点击入口打开/聚焦同一右侧栏标签。
  - 右侧栏为宿主管理的停靠面板，点击对话框其他区域不会自动关闭（这是与旧悬浮气泡不同的预期行为）；用户可通过 `Esc`、“关闭”、标签栏关闭控件或宿主折叠控件收起。
  - 所有金额处都有“估算，以官方账单为准”的可见文字；未报告 usage、待配置金额与离线快照都明确标注，不隐藏降级状态。
  - 只使用运行时 Theme 实际存在的 `--dsw-alias-*` token 与继承字体，不引入字面色板。
- `conversation.chat.assistant-actions` → `id: "yufan.turn-badge"`（`order: 30`）
  - 按插槽提供的 `messageId` 和 `sessionId` 从同一份 host 快照取数。
  - 官方插槽只为每个已完成 turn 的最终回答挂载一次；显示所属 **本轮** 的压缩 token 汇总、两位小数估算金额与短“估算”标识。鼠标悬停或键盘 Tab 聚焦显示官方 `HoverCard` 详情，包含精确 token、精确六位小数金额、四桶构成、异常次数、最后请求明细与完整金额声明。触发器有 `tabIndex=0` 与 `aria-describedby`；失焦或移出关闭。usage 缺失时显示“未报告 usage”，未定价或部分定价时按上文状态文案显示。

Host 与 Client 之间只有两个同源、需认证、只读路径（由 Host `webServer` 注册，默认鉴权规则不放宽）：

- `GET /yufan/api/snapshot?sessionId=…`：返回当前会话快照 JSON。
- `EventSource /yufan/api/events?sessionId=…`：SSE 推送同一份快照；Host 在数据变化时广播。Client 断开事件流后关闭旧源，按 1s、2s、4s、8s、16s、30s（上限）做指数退避重连，最多 6 次；每次重试同时重新 GET 全量快照，`onopen` 成功会清零计数并再次全量刷新（旧的冻结快照不会覆盖更新的 SSE 帧）。超过上限后状态变为 `realtime-unavailable`，面板明确显示“重连已停止 / 已达上限”，不再无限“重连中”；届时需要刷新页面恢复。Host 在重试预算内重启后无需重启插件即可自动恢复。

Client 不直接读取 session 日志、不自己折叠事件、不包含任何密钥。`YufanClient` 对同一会话共享一个订阅通道，最后一个面板／标注卸载时关闭 SSE、中止请求并清理缓存。

## 构建与检查

要求 Node 24（当前工具链实测：TypeScript 7.1.2、esbuild 0.28.2）：

```text
npm install
npm run typecheck
npm run build
npm test
```

- `build.mjs` 生成 `dist/index.js`（Host bundled ESM，包含 MIT 许可的 Schemastery 依赖）与 `dist/client.js`（CJS 包装进 `window.__ModuleLoader__.load`，external `react` 与共享基线 `@deepseek-ai/dsh-client-ui-primitives/client`；官方 `HoverCard` 不打包进鱼饭，由 DSH 在运行时提供）。
- `npm test` 运行 6 个测试文件，共 33 项：`tests/turn-badge.test.mjs`、`tests/snapshot-client.test.mjs`、`tests/coverage-rollup.test.mjs`、`tests/boundary-audit.test.mjs`、`tests/model-aliases.test.mjs`、`tests/bill-csv.test.mjs`。覆盖 token 与金额格式化、回合/会话展示、未知模型提示、价格锁与别名、SSE 断线重连、覆盖口径（子代理合计／今日全部／辅助调用计数）及只读插件边界等用例。
- `files` 分发内容为 `dist/index.js`、`dist/client.js`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`、`README.md`、`LICENSE`；不包含任何密钥、账本或本地配置。
- 插件行配置由 `cordis.patch.yml` 的 `id: yufan`、`name: dsh-yufan` 插入，默认 `config: {}` 由 schema 填充。

## 已知限制与维护点

- 节假日表需随国务院办公厅年度通知更新；超出现有年份范围时金额待配置，这是故意降级。
- 未提供 usage 的已提交回复在 UI 中明确计数为“未报告 usage”，其 token 与金额无法补算。
- 子代理合计只覆盖当前 Host 实例已知且被 DSH 标记为 `origin: "subagent"` 的后代会话；未加载或已释放的历史子会话不回填。
- 插件安装前的历史会话不做回填，仅统计安装后采集到的事件。
- 无 usage 的标题生成、联网搜索、纯重试等辅助请求不计 token 与金额；标题生成和联网搜索只显示次数警告，纯重试仍只体现为已有异常计数。实际扣费可能包含服务端搜索辅助调用，不能仅凭鱼饭估算对平官方账单。
- 账本没有跨进程写入锁，适合单 Host 进程内的 DSH 插件；读取到损坏账本时不会自动修复或覆盖。
- 布局由官方右侧栏和 composer dock 决定；`panelPosition`、`collapsed` 为兼容保留的旧配置，不再用于定位或自定义拖拽。窗口缩放与窄窗口布局由宿主侧栏的官方响应式/全屏规则处理。

## 变更记录

### 0.2.2 — 2026-12-25

- 新增官方账单 CSV 手动对账（第一期，纯浏览器内存解析）：支持多文件导入与去重、按北京日期和 Paid/Granted 钱包汇总、token/请求/工具/模型统计、格式与币种警告，以及与今日鱼饭金额的对照；不上传、不持久化、不写入账本，不保留 api_key/user_id/project 等字段，新增 `tests/bill-csv.test.mjs` 10 项测试。
- 动作行徽章对齐 DSH 原生幽灵信息按钮：去掉描边胶囊与品牌色加粗，默认只显示金额或状态短文案；“鱼饭”名称保留在悬浮详情标题与无障碍标签中，键盘焦点、Esc/失焦关闭与既有明细不变。
- 金额短文案降噪：正常态显示“¥x 估算”，部分计价、未上报 usage、待配置等降级状态保持显式提示。
- 测试为 6 个文件 33 项全部通过；无计价规则、快照 schema、路由、服务白名单或存储结构变更。0.2.1 未生成安装包或标签，相关体验改动随本版一并发布。

### 0.2.1 — 2026-12-25

- 新增 `formatCacheHitRate` 纯函数并在本轮／本会话 UsageCard 底部显示“缓存命中率”；零／非法输入不显示，既有 formatter 测试新增 8 条断言。
- 估算文案降噪：明细行不再重复长免责句，合计保留短“估算”并加入 `title`，今日卡标题统一为“金额合计”，缓存写入为 0 时隐藏该分句。
- 辅助调用提示块改为卡片底 + 左侧 warn 强调条 + 橙色标题／灰色正文；无计价、存档或契约变更，测试 5 个文件 23 项。

### 0.2.0 — 2026-12-24

- 新增可选的 `related` 快照字段与“含子代理合计”卡：按 DSH `origin: "subagent"` 的父子关系汇总当前 Host 已知的后代会话，不改写 ledger。
- 新增可选的 `today` 快照字段与“今日已计量（全部会话）”卡：按北京时间汇总本机账本中全部会话的已定价金额、会话数、价格锁数与待配置数。
- 新增 `auxiliary` 快照字段与次数警告：展示 `web/deepseek-search-llm-request`、`session/title-llm-request` 的本会话／今日计数，并明确它们没有响应 usage、未计入估算。
- 补充覆盖口径文档与 Host/UI 测试；当时 `npm test` 共 38 项（后续 C5 收缩后为 23 项）。未修改 0.1.3 的价格表、价格锁算法与只读边界。
- 0.2.0 是纯只读 token 计量线，不包含已回退的 0.2.0-a/b/c 手动本金／校正记账与写路由实验；版本号与废弃预发布实验同名但不继承其功能。
- C1/C2（`af365e7`）为内部死代码清理、TypeScript 未使用符号门禁与计价视图去重，无快照字段、原因码、计数或价格变化。
- C5（`9479975`）移除从未发布的 DeepSeek 余额查询、火山方舟 Ark 对账与插件内 Key／AK／SK 配置及对应 UI、快照字段和专属测试；保留两条只读路由、只读服务白名单、快照／SSE 无密钥断言与 AST／能力／fetch 静态白名单等安全审计。

### 0.1.3 — 2026-12-18

- 新增 `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 到 `deepseek-flash` 的显式别名兜底。
- 模型匹配统一做 trim 与 ASCII 大小写归一，自定义价格表语义不变。
- 未知模型在每轮明细与悬浮详情显示原始 `model` 与“金额待配置”。
- 新增别名与 UI 测试，共 36 项通过。
- 别名只影响新计价，不重算、不迁移历史 ledger 价格锁。

### 0.1.2 — 2026-12-18

- 新增只读／零代理边界审计与 `tests/boundary-audit.test.mjs` 的 6 项测试；运行时行为无变化。
- `npm test` 当前共 27 项；分发包为 `dsh-yufan-0.1.2.tgz`，旧 `dsh-yufan-0.1.0.tgz` 与 `dsh-yufan-0.1.1.tgz` 保留但已过时。

### 0.1.1 — 2026-12-18

- 未报告 usage 提示改为中性说明文案。
- 测试增至 21 项（发布时；其后的只读边界审计补充至 27 项，不改变版本号）。
- 旧分发包 `dsh-yufan-0.1.0.tgz` 已过时，仅保留供追溯，不应安装；0.1.1 分发包为 `dsh-yufan-0.1.1.tgz`。

## 许可与来源

- 插件代码原创，采用 MIT 协议（见 LICENSE）；`icon.svg` 为原创矢量图。
- 构建仅打包自身依赖 Schemastery（MIT）；不打包或复制任何社区插件代码。

## 1 分钟手动验收清单（检查点 6A）

自动 DOM 测试已覆盖 `tabIndex=0`、`aria-describedby` 关联、focus 打开、blur／Escape 关闭与完整金额／免责声明；真实 DSH 页面中的鼠标悬停视觉、宿主边界和窗口／缩放组合仍需人工按以下步骤确认。这里只记录检查方法，不使用自写浮层绕过宿主限制。

检查点状态：5C 以“自动化测试通过 + 本清单”作为开发侧闭环；用户已确认 0.1.1 手动复测通过（2026-12-18）。下表保留为后续改动时的复核清单。

| 检查项 | 操作步骤 | 预期结果 | 不通过时的现象 |
|---|---|---|---|
| hover 打开与移出关闭 | 鼠标悬停在一个已完成回答动作行的 `鱼饭 本轮 … 估算` 上，停留约 0.2 秒；随后把鼠标移出徽章到别的消息或空白处。 | 徽章下方出现官方 HoverCard（下方空间不足时由官方组件自行翻转），显示精确 token／金额、四桶、最后请求与完整免责声明；移出后自动关闭。 | 不出现详情；仍只有浏览器 `title`；移出后卡片不消失；显示的是单步数据而非本轮汇总。 |
| 键盘 Tab 与失焦／Esc 关闭 | 把焦点放回页面，按 Tab 移动到 `鱼饭 本轮 … 估算`，确认出现焦点环；再按 Tab 移出；重新 Tab 聚焦后按 Esc。 | 焦点可见，聚焦时打开同一详情；移出焦点关闭；Esc 关闭详情且不误关右侧栏／发送区。 | Tab 无法到达徽章；只有鼠标能打开；blur／Esc 后卡片常驻；Esc 关闭了无关面板。 |
| 窄窗口换行与详情卡边界 | 把对话列拖窄到约 480–640px，依次 hover 最新回答和一个靠近右侧／底部的徽章；空间不足时观察动作行。 | 短徽章在动作行内正常换行，不遮挡原生统计或上下文触发器；详情卡由官方组件保持在视口内，超长内容可在卡内滚动，页面没有横向滚动条。 | 徽章文字撑破动作行；详情卡被窗口右边／底边切掉；横向滚动或盖住上下文按钮。 |
| 125%／150% 缩放 | 用 DSH/Chromium 的界面缩放依次设为 125%、150%，重复 hover 与 Tab 聚焦（含窄窗口）。 | 徽章、原生统计和上下文用量百分比仍各自可见可点；详情卡边界、换行和内部滚动正常。 | 重叠、文字被裁、卡片越界或错位；按钮不可点击。 |
| 宿主 overflow 是否裁剪 | 在动作行贴近聊天列边缘、右侧栏打开或很窄时 hover；观察卡片是否被聊天滚动容器／侧栏裁切。 | 官方 HoverCard 通过自身 portal 浮在宿主容器外，不被宿主 overflow 裁剪；无需改宿主 CSS。 | 卡片被裁切／盖住。若发生，只记录现象并归为“已知限制（依赖宿主组件）”；不得自写 Portal、fixed 坐标或全局 overflow 覆盖。 |
| 右侧栏面板拖动／折叠／最小化 | 点击底部“鱼饭 → 明细”打开右侧栏；拖动官方侧栏边界调整宽度，点击鱼饭面板“收起”，再用官方标签／全屏控件收起、展开；点击“关闭”或按 Esc 后重新点击 dock 入口。 | 宽度调整由官方 DockKit 侧栏完成；收起保留标签，点 dock 可重新打开；关闭后焦点回到 composer 的鱼饭入口；内容、滚动和已选标签稳定。 | 出现自写拖拽浮窗；收起后标签丢失或无法用 dock 重开；焦点不归还；遮挡输入／发送／原生统计。 |

已知限制（依赖宿主组件）：官方 HoverCard inline 在 DSH 0.3.0-rc.4 中宽度上限为 300px（不超过建议的 380px），边界翻转、portal、滚动与焦点开关都依赖 DSH 提供的官方组件版本；如果它被宿主容器裁剪，本插件不会自建第二套浮层或覆盖宿主 CSS。
