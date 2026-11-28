# 书童共享项目服务

让 Codex、Claude Desktop 与书童读写同一部小说。这里处理项目资料和保存，不需要模型 API Key，也不会调用模型。原有生成按钮、提示词模板和 AI 转发站继续独立工作。

第一版由书童主进程提供服务：需要运行此工作树的书童，并打开目标小说。只接受当前打开、且与客户端配置路径一致的作品。关闭或重新打开作品后，旧会话失效，需要重新连接并重读资料。

## 启动

在软件源码目录运行：

~~~sh
pnpm dev
~~~

在书童里打开小说作品目录。下面的 `--project` 必须填写这部小说的目录，不是 AI-Novel-Writer 软件源码目录。

启动后书童会在应用配置目录创建 `shared-project-service.json`。它记录本机随机端口和当前进程的访问令牌；客户端自动读取，不需要手填端口。请不要分享这个文件。默认位置：

| 系统 | 文件 |
| --- | --- |
| macOS | `~/Library/Application Support/ai-novel-writer/shared-project-service.json` |
| Windows | `%APPDATA%/ai-novel-writer/shared-project-service.json` |
| Linux | `$XDG_CONFIG_HOME/ai-novel-writer/shared-project-service.json`，未设置时使用 `~/.config` |

自定义书童配置目录时，在下面的客户端参数末尾加 `--connection-file /绝对路径/shared-project-service.json`。

## 在桌面 Agent 中接入

把示例路径换成当前源码位置和小说目录。合并到已有 MCP 配置中，保留其他服务。

Claude Desktop 的配置片段：

~~~json
{
  "mcpServers": {
    "shutong-project": {
      "command": "node",
      "args": [
        "/absolute/path/to/AI-Novel-Writer/tools/shared-project/mcp.mjs",
        "--project",
        "/absolute/path/to/novel"
      ]
    }
  }
}
~~~

Codex 的 MCP 配置片段：

~~~toml
[mcp_servers.shutong-project]
command = "node"
args = ["/absolute/path/to/AI-Novel-Writer/tools/shared-project/mcp.mjs", "--project", "/absolute/path/to/novel"]
~~~

如果桌面应用找不到 Node，把 `command` 换成 `which node` 显示的绝对路径。客户端只使用 Node 内建模块，不需要另装 npm 依赖。

接入后可以说：

> 连接书童项目，读取故事配置、角色和第三章蓝图。先讨论主角动机，暂时不修改。确定方案后，把角色与蓝图作为一次提交保存，并核对保存结果。

## 可用工具

| 工具 | 作用 |
| --- | --- |
| `connect_project` | 连接指定小说，返回会话和章节索引 |
| `read_project_document` | 读取最新资料、正文和 revision |
| `commit_project_changes` | 原子提交一项或多项授权修改 |
| `list_project_changes` | 分页查看经共享服务提交的修改历史 |
| `get_project_change` | 查看某次修改前的快照和保存收据 |

读取目标的形状：

| 内容 | target |
| --- | --- |
| 故事配置 | `{"kind":"config"}` |
| 故事前提 | `{"kind":"architecture","section":"premise"}` |
| 世界观 | `{"kind":"architecture","section":"worldbuilding"}` |
| 情节大纲 | `{"kind":"architecture","section":"synopsis"}` |
| 角色名单 | `{"kind":"characters"}` |
| 第三章蓝图 | `{"kind":"blueprint","chapterNumber":3}` |
| 第三章最新正文 | `{"kind":"draft","chapterNumber":3}` |

每次读取返回 `target`、`revision` 和 `value`。保存时传入刚读到的 revision：

~~~json
{
  "operationId": "unique-change-id",
  "reason": "采用讨论确认的第三章转折",
  "changes": [
    {
      "target": {"kind":"blueprint","chapterNumber":3},
      "expectedRevision": "替换为读取返回的64位revision",
      "value": {"purpose":"主角主动返回矿山","suspenseHook":"同行人发现他携带的旧徽章"}
    }
  ]
}
~~~

保存规则：

- 配置和蓝图的 value 是字段补丁；未提交的字段保持原样。蓝图的定稿摘要和角色图谱属于派生信息，不能通过普通修改伪造。
- 架构的 value 是完整文本；正文的 value 是完整章节文本，每次新增一个草稿版本，原稿和定稿保留。
- 角色的 value 是读取结果中的完整 entries 数组。保留现有 characterId 和关系的 targetCharacterId；新增角色使用 `draft:<UUID>`，服务分配正式 ID。移除条目会退休对应角色，所以不要用不完整名单覆盖。
- 一批修改在一个 SQLite 事务中保存。任一对象版本冲突、字段无效或角色校验失败，整批不保存。
- 网络重试使用相同 operationId 和相同请求，不会重复创建草稿。返回 `idempotent: true` 表示原提交的收据，不代表当前内容仍等于该历史快照；继续编辑前重读资料。
- 保存后书童刷新资料和草稿列表。未保存的本地编辑保留；同字段冲突时应核对后再保存。新草稿不会强行替换当前正在编辑的旧版本。

## 把正文交给其他 AI 写作

在待写章节或蓝图的「写作此章 / 写第 N 章」旁点击「复制完整提示词」，可取得已渲染的系统指令与正文写作提示词。本次写作选项里的作者指导和检索关键词同样生效；不需要配置生成模型，也不会启动生成或保存正文。

导出复用正文生成的模板、材料筛选与写作 Skill 注入，包含当前可用的设定、角色、前文、参考材料和篇幅要求。自动流程中另一次模型调用生成的短细纲不在导出内容中；已有的材料容量规则仍然适用。

把提示词交给其他 AI 后，可将完整正文保存为 UTF-8 的 `.md` / `.txt` 文件，或直接粘贴给已连接共享服务的 Agent，并明确作品、章号以及“这是完整替换稿”。保存前重读该章最新正文与 revision，经 `commit_project_changes` 新增草稿版本，原稿与定稿保留。不要直接覆盖数据库或将磁盘同名文件视为已经保存。

## 命令行入口

在软件源码目录中：

~~~sh
node tools/shared-project/client.mjs --project /absolute/path/to/novel describe
node tools/shared-project/client.mjs --project /absolute/path/to/novel read '{"kind":"config"}'
node tools/shared-project/client.mjs --project /absolute/path/to/novel history
node tools/shared-project/client.mjs --project /absolute/path/to/novel commit - < change.json
~~~

`change.json` 使用上面的提交格式。CLI 每次连接指定作品；MCP 在当前进程内保留连接会话。

## 当前范围

这一阶段开放数据库中现有的作者资料读写；可编辑 Markdown/JSON 工作副本、后台独立运行、复用生成模板的外部工作流是后续阶段。不要直接修改 SQLite，也不要把新建同名 Markdown 当作已修改故事设定。

共享服务提交会保存修改前后内容、原因和收据；正文同时进入已有草稿版本机制。现有书童界面保存的内容可立刻被服务读取，但不会倒填为共享服务的历史记录。

新增 M07 把项目数据库从 schema 7 升级至 8，以保存共享提交历史。旧项目保留原内容；schema 7 备份仍可校验和恢复，新备份使用 schema 8。升级后的作品应由此版本或更新版本打开。

常见错误：

| 错误 | 处理 |
| --- | --- |
| `PROJECT_NOT_OPEN` / 连接文件不可用 | 运行此版本书童并打开小说 |
| `SHARED_PROJECT_NOT_OPEN` | 核对 --project 指向当前打开的小说 |
| `PROJECT_SESSION_STALE` | 重新 connect_project，重读资料后再提交 |
| `SHARED_PROJECT_REVISION_CONFLICT` | 另一端已保存，重读并合并修改 |
| `SHARED_PROJECT_OPERATION_CONFLICT` | 相同 operationId 被用于不同请求；新修改使用新 ID |
