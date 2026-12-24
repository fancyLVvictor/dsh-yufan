# AGENTS.md — dsh-yufan 协作规则

本文件面向人类与 AI 编码助手。鱼饭是 DSH 本地只读 token 计量插件；完整行为以 README.md 与 logs/ 为准。本文件只放稳定规则，不记录易变的提交哈希、产物哈希或临时进度。

## 开工顺序

1. 运行 `git status -sb` 与 `git log --oneline -5`，确认工作区与基线提交。
2. 阅读 `logs/README.md`（含「开放口径与禁区」小节）和 `package.json` 版本对应的 `logs/<version>.md`。
3. 涉及代码时先读 `src/index.ts`、`src/collector.ts`、`src/ledger-store.ts` 与对应 `tests/`；改动后运行 `npm run typecheck`、`npm test`、`npm run build`。

## 授权与提交

- 默认不执行 `git commit`、`git push`、`git tag`、`npm pack`、`npm publish`；仅在用户本次任务明确授权的动作与文件范围内执行，不扩大范围。
- 提交使用显式路径 `git add <files>`，不使用 `git add -A` 或 `git add .`；不覆盖历史 `*.tgz`，不改写已提交历史，不使用 `--no-verify`。
- 升版本号、打 tag、push、发包必须分别获得用户明确指令。

## 只读边界与数据安全

- 插件只被动消费已提交的 `session/event` 与只读会话查询，仅注册两条同源只读路由；不做代理、拦截、请求改写、会话写入或写 RPC。
- 仅向 `ledger.json` 写价格锁；未经用户明确授权，不读取、打印、迁移或删除账本正文；不访问或修改 DSH profile 中的 API Key、AK/SK、Cookie。
- 不擅自修改 `LEDGER_VERSION`、快照 `schemaVersion` 与价格/峰谷常量；Balance 调参、Content 文案、State 运行时与存档不得混放。
- `tests/boundary-audit.test.mjs` 中的路由、服务白名单、快照/SSE 无密钥断言、AST/fetch/能力白名单是安全网；不得为让测试通过而删除或放宽，确需调整必须在版本日志说明理由。

## 已否决方向（未经用户重新立项不得恢复）

- 手动本金/校正记账及任何 POST 写路由（检查点 0.1.4-r 已整体回退）。
- DeepSeek 余额查询、火山方舟 Ark 对账、插件内 API Key/AK/SK 配置与对应面板（C5，提交 9479975 删除）。
- 账号密码、Cookie、爬虫同步官方用量；官方对账仅考虑由用户手动导出 CSV 后导入（尚未实现）。

## 日志与版本

- 同一版本的检查点追加到当前 `logs/<version>.md`；升版时新建 `logs/<new-version>.md` 并更新 `logs/README.md` 入口。
- 不回改已提交的历史日志段落；提交前无法写入该提交自身哈希时，用后续追加的“发布/提交记录”补全。
- `logs/`、`scripts/`、`AGENTS.md` 不进入 `package.json` 的 `files` 发布白名单；`*.tgz` 与 `node_modules/` 已由 `.gitignore` 忽略。
- 日志禁止写入密钥、凭据、消息正文或账本逐条明细，只记录聚合数字、文件路径、哈希与提交号。

## 合规

- 代码与原创素材采用 MIT；不复制未授权代码、视频文案、商用字体或音效。
- 新增第三方依赖前确认许可证可商用并在版本日志说明；当前构建仅打包 MIT 许可的 Schemastery。
