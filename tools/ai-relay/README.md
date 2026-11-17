# 书童 AI 转发站

把书童的生成请求交给本机的 Codex、Claude 或其他工具，再将结果交回原来的写作流程。需要 Node.js 22.14+，不需要安装额外 npm 包。共享项目服务 `shutong-project` 负责作品读写；这里的 `shutong-relay` 负责生成任务。

## 自动模式

书童的运行卡片会显示真实章节完成数、总耗时、本章与单次请求耗时，以及最近连接响应、模型活动和候选输出的时间。点击「展开运行详情」，或顶栏的底部面板图标，可打开「流程 / 实时输出 / 日志」控制台；支持拖动高度、筛选、复制和导出日志。

候选预览不参与正式写回，仍须经过原来的完整结果校验和保存。连接心跳不会推动章节完成数；长时间没有模型新活动时可选择继续等待，或中止并保留已有结果。「继续等待」不会重新提交任务或延长执行预算。本机最多保留最近 12 条运行记录，持久日志容量限制在 250,000 字符以内，优先保留最近记录，为未保存的作者草稿留出空间。重启后的记录明确标为快照；恢复生成仍从书童原有的候选与恢复入口操作。

更新代码后需在没有生成任务时重新启动转发站。终端日志会显示本机时间、任务用途、耗时和最近模型事件时间；完整请求标识收在书童控制台的技术详情中。app-server 的公开回复增量用于预览，私有推理文本不进入这份跟踪记录。CLI 和人工接手模式只报告能够确认的领取与完成状态。

先安装 Codex CLI 并执行 `codex login`。检查当前账号与可用默认模型：

```sh
node tools/ai-relay/relay.mjs doctor
```

这项检查只读取账号与模型列表；实际能否生成仍以真实运行结果为准。转发站不读取或复制账号令牌，由 Codex 管理登录和刷新。[官方 app-server 协议](https://learn.chatgpt.com/docs/app-server)定义了这套账号、线程和生成生命周期。

复制示例配置并启动：

```sh
cp tools/ai-relay/relay.config.example.json tools/ai-relay/relay.config.json
node tools/ai-relay/relay.mjs serve
```

示例的 `codex` 通道使用原生 app-server：

```json
{
  "channels": {
    "codex": { "mode": "app-server", "command": "codex", "timeoutMinutes": 20 },
    "claude": { "mode": "manual" },
    "gemini": { "mode": "manual" }
  }
}
```

可用 `model` 指定账号实际可用的模型；省略时选 Codex 返回的默认模型。原生适配要求 ChatGPT 登录，仅在 `turn/completed` 且状态为 `completed`、取得最终文本之后才接受结果；失败、取消或提前断开均不能算成功。每条任务使用独立的临时线程。

在书童「设置 → AI 模型」新增模型：

| 设置项 | 值 |
| --- | --- |
| 接口 | 自定义 / OpenAI 兼容 |
| 地址 | `http://127.0.0.1:8787/codex/v1` |
| API Key | 本地占位值，例如 `local-relay` |
| 模型名 | `codex-relay`，实际模型由转发站配置选择 |
| 用途 | 生成 |

再在分工模型或本次写作选项里选中它。点击「写第 N 章」后，细纲、正文等连续请求会自动处理，结果仍由书童执行原有字段、篇幅和保存校验。

`--port` / `AI_RELAY_PORT` 可改端口；`--inbox` / `AI_RELAY_DIR` 可改收件目录（默认 `~/ai-relay-inbox`）；`--config` / `AI_RELAY_CONFIG` 可指定配置文件。配置在新请求到来时读取。转发站只监听 `127.0.0.1`，使用期间保持运行。

## CLI 自动模式

也可把通道设为 `cli`，使用自己已安装、已登录的命令行工具：

```json
{
  "channels": {
    "codex": {
      "mode": "cli", "command": "codex",
      "args": ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "--output-last-message", "{output}", "-"],
      "timeoutMinutes": 20
    },
    "claude": {
      "mode": "cli", "command": "claude",
      "args": ["-p", "--output-format", "text", "--tools", "", "--strict-mcp-config", "--mcp-config", "{\"mcpServers\":{}}", "--disable-slash-commands", "--no-session-persistence"],
      "timeoutMinutes": 20
    }
  }
}
```

参数以本机 CLI 的 `--help` 为准。命令从临时工作目录启动，提示词默认通过标准输入传递；`{prompt}` 可用作参数占位符，`{output}` 是最终答案文件。命令不经过 shell，提示词里的引号和命令字符作为数据传入。Windows 请提供可直接启动的可执行程序，或使用 Node 加 CLI 脚本路径，不能依赖 shell 启动 `.cmd`。

同一通道串行处理。CLI 必须以零退出码结束且返回非空、合法的结果才会被接受。超时先终止进程组，随后强制结束仍未退出的进程；书童断开等待也会取消子进程。命令失败、空输出或无效 JSON 会退回人工队列，原因记录到 `<通道>/<任务id>.cli-error.txt`，不会自动重试模型调用。

## 安装桌面 MCP

安装到 Codex：

```sh
node tools/ai-relay/relay.mjs install --client codex --platform codex
```

安装到 Claude Desktop：

```sh
node tools/ai-relay/relay.mjs install --client claude --platform claude
```

安装器使用 Node 与入口脚本的绝对路径，只合并 `shutong-relay`，保留 `shutong-project` 和其他配置。修改前保存权限为 0600 的备份，重复安装相同配置不重复修改。`--dry-run` 只显示将安装的条目，`--config-file` 可指定配置文件，`--port` 必须与转发站一致。安装后重新加载桌面客户端，让新工具进入会话。

通道设成 `manual` 后，可在对应桌面 AI 中说：

> 完成本次书童工作流：领取任务，记住 workflowId，按提示词生成并交回，持续处理同一工作流，直到书童报告完成。

工具包括 `list_tasks`、`get_next_task`、`wait_for_task`、`get_task`、`claim_task`、`renew_task`、`release_task`、`submit_result`、`list_workflows` 和 `get_workflow`。

领取是独占的，默认租约 10 分钟；长任务需 `renew_task`。MCP 进程会保留自己的租约令牌，提交时自动携带。过期令牌不能覆盖新处理者的结果；丢失提交回执时，可用同一个令牌和相同内容重交。配置的平台同时约束查询、领取和提交。

当前开发版书童会给每次生成传入工作流 ID，所有步骤结束并保存之后才发送完成信号。短暂没有任务不代表工作流完成。工作流等待作者确认时，仍需在书童里确认；MCP 不代替审稿意见的采用、修稿合并或定稿批准。旧版书童未发送工作流 ID 时，只能逐条处理任务，不能准确报告整次完成。

## 网页面板与文件交接

打开 `http://127.0.0.1:8787/`，先「领取并复制提示词」，再粘贴结果交回。面板也可续租或释放任务；校验失败时保留结果供更正。

文件交接同样需要先通过 MCP 或面板领取。提示词保存在 `<收件目录>/<通道>/<任务id>.prompt.md`，结果写入同目录 `<任务id>.answer.json`：

```json
{ "leaseToken": "领取时得到的令牌", "content": "完整正文或 JSON 文本" }
```

旧的无租约 `.answer.md` 不再自动采用，避免迟到结果覆盖已被其他处理者领取的任务。对于 `json_object` 请求，转发站会检查 JSON 语法和对象形状；章节字段和故事规则仍由书童的原有校验负责。其他结构化格式会被明确拒绝。

## 超时与恢复

任务、租约、结果和工作流状态保存在 `relay-state.json`，一个收件目录只允许一个转发站进程。完成的结果与回执还会写入 `_done/`。

服务重启后，尚未完成的任务标为中断；原来的 HTTP 连接不能被恢复。请在书童里使用已有恢复或重试入口。同一工作流和相同请求再次到来时，已完成结果可直接重放，中断任务重新进入队列。恢复不会把未交回的结果伪报成已保存，也不会自动调用模型。默认任务等待上限为一小时，书童自身更短的截止时间仍然生效。

## 验证

离线协议、租约、结果校验、超时与恢复测试：

```sh
node --test --test-timeout=10000 tools/ai-relay/relay.node-test.mjs
```

真实账号实机验证需要先 `pnpm build`，然后显式执行：

```sh
node tools/ai-relay/verify-real.mjs --mode app-server --command codex --out .runtime/ai-relay/real-native
node tools/ai-relay/verify-real.mjs --mode cli --command codex --out .runtime/ai-relay/real-cli
```

这两条命令会调用真实模型并使用账号额度。它们沿用仓库 `verify` 驱动的隔离目录与屏幕外 Electron 窗口，创建独立测试作品，从界面启动完整写章流程，验证细纲和正文调用、全文保存、数据库逐字一致和工作流完成回执。结果 JSON、截图与日志留在输出目录；不编辑当前打开的作品。

知识库继续使用现有本地全文检索。本地向量模型仍通过原有检索模型设置按需配置，转发站不额外安装模型。
