# 鱼饭版本调整日志

本目录给人和其它 AI 阅读：记录当前版本、项目框架、每次调整的变更、验证结果、兼容边界与后续注意事项。

## 命名与维护规则

- 日志文件名使用 `package.json` 的当前 `version`，例如 `logs/0.1.3.md`。
- **每次对插件做出调整后，在该次工作的最后更新或生成本版本的日志，并在回复中给出日志路径。**
- 同一版本内的多次调整：追加到该版本文件顶部最近的「调整记录」中，不覆盖旧记录；版本升级时新建 `<new-version>.md`。
- 如果只是检查点名称变化而 `package.json.version` 没有变化（例如历史检查点 `0.1.4-r`），仍归入当前实现版本 `0.1.3.md`，并在记录里注明检查点名称。
- 日志不得写入真实 API Key、Cookie、凭据、用户消息正文或本地账本逐条明细；只写聚合数字、文件路径、哈希和提交号。
- `0.1.0`、`0.1.1`、`0.1.2` 是事后回填：依据当时保留的 `dsh-yufan-0.1.*.tgz` 内 README/package.json 与本仓库变更记录，不冒充当时实时生成的日志。
- 本文件中的「开放口径与禁区」是跨版本长期小节，不属于按版本追加的调整记录；易变的 HEAD、领先提交数、tgz 哈希与工作区状态不写入该小节，由 Git 与校验脚本实时获取。

## 当前状态入口

- 当前包版本：**0.2.0**（`package.json.version` 与 `src/index.ts VERSION` 一致）
- 运行时提交说明：发布提交 `8702a4f1f44d52213c6140eea2ca65fba3ac0244`；0.2.0 本地 tgz 已生成（未 publish/tag）；2026-12-24 已 push `main` 至 `e20a199`。
- 当前日志：[0.2.0.md](0.2.0.md)
- 历史回填：[0.1.0.md](0.1.0.md)、[0.1.1.md](0.1.1.md)、[0.1.2.md](0.1.2.md)、[0.1.3.md](0.1.3.md)
- 项目总说明：[../README.md](../README.md)
- 本机仓库位置：K:\DSH work（work）\YUFAN（2026-12-24 经 K:\DSH work\dsh-yufan、K:\DSH work（work）\dsh-yufan 迁入并改为现名；npm 包名仍为 dsh-yufan）
- 公开仓库：<https://github.com/fancyLVvictor/dsh-yufan>

## 开放口径与禁区（跨版本）

本节记录 Git 与源码无法直接表达、但更换会话或 AI 后容易丢失的判断。

### 已否决方向（未经重新立项不恢复）

- 手动本金/校正记账与 POST 写路由：检查点 0.1.4-r 已整体回退；旧 `manual-account.json` 已确认不存在。
- DeepSeek 余额查询、火山方舟 Ark 对账、插件内 Key/AK/SK 配置与对应 UI：C5（提交 `9479975`）删除。
- 账号密码/Cookie/爬虫同步官方用量；官方账单对账的候选方向是用户手动导出 CSV 后导入，尚未实现。

### 尚未统一的口径（改动属于行为变更，需先补测试并单独确认）

- 无效 usage：会话金额视图跳过 `usage === null` 的步骤，而今日 `entriesForDate` 汇总可能把 `invalid-usage` 价格锁计入 unpriced；两处差异保持现状，统一前需补覆盖测试。
- 子代理血缘（`origin`/`parentSession`）与辅助调用计数是 Host 进程内状态，重启或未加载会话不回填；`ledger.json` 不保存 parent/origin。持久化属于独立运行时状态设计，不得回写价格锁。
- `web/deepseek-search-llm-request` 与 `session/title-llm-request` 没有响应 usage，只计数、不按次估价，避免与主消息上下文 token 双算；真实 usage 契约尚未调研。
- “今日已计量”按北京时间日期汇总价格锁，“本会话”是该 session 事件重放的跨日累计，二者口径不同，不能直接比较大小。

### 外发授权

- `git push`、`git tag`、`npm pack`、`npm publish` 均需用户当次明确指令；本地提交也不得超出当次授权的文件与提交信息范围。

## 每次日志建议结构

```md
---
log_format: 1
version: "<版本>"
last_updated: "<ISO 日期>"
status: "<released/current/unreleased-patch>"
---

## 版本快照
版本、日期、提交、包/tgz、关键产物

## 项目框架
Host/Client/构建/测试/数据流（有变化才改）

## 调整记录
日期 + 目的 + 改动文件 + 行为/接口变化

## 验证
执行过的命令、通过数、构建大小/哈希

## 兼容、数据安全与已知边界
不能保证的能力、后续 AI 不可误改的口径
```

## 给下一个 AI 的最短阅读顺序

1. 本页与当前版本日志；
2. `../package.json`（版本、`dsh` 清单、scripts）；
3. `../README.md`（完整行为与边界）；
4. `../src/index.ts`、`../src/collector.ts`、`../src/ledger-store.ts`、`../client/YufanPanel.tsx`；
5. `git status` / `git log`，确认当前工作树是否还有未提交改动。
