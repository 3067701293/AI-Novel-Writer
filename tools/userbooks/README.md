# 用户书库 MCP

这是给二创考据和插图参考用的本地只读资料库。启动时读取 `userbooks/wzzs_origin/txt_novel/` 和 `Illustration_index/插图总表.csv`，按需读取报告和图片。需要 Python 3.9 或更新版本，仅使用标准库。更新正文或总表后重启服务进程。

## 接入

在支持 MCP Resources 和本地 stdio 的客户端里添加一个名为 `userbooks` 的服务，命令为 `python3`，参数为 `tools/userbooks/mcp.py` 的绝对路径。下面用常见的 MCP JSON 配置形式表示，配置结构以客户端为准。

```json
{
  "mcpServers": {
    "userbooks": {
      "command": "python3",
      "args": ["<仓库路径>/tools/userbooks/mcp.py"]
    }
  }
}
```

客户端决定如何展示资源，以及是否把读到的内容送入模型上下文。能读取资源的客户端也可能只显示图片的二进制响应。图片能否作为视觉输入，要在实际使用的客户端和模型上确认。

## 从目录到原文和图像

| 地址 | 返回 |
| --- | --- |
| `userbooks://library/catalog` | 作品、35 卷的入口和报告链接 |
| `userbooks://wzzs/volumes/{volume}` | 卷名、正文行数、开头入口、分卷插图目录 |
| `userbooks://wzzs/volumes/{volume}/lines/{start}-{end}` | 两端都包含的原文行段，每次最多 80 行 |
| `userbooks://wzzs/illustrations/{image_id}` | 单图描述、原始出处、插入位置和相关资源 URI |
| `userbooks://wzzs/illustrations/{image_id}/thumbnail` | 图库已有的 JPEG 缩略图 |
| `userbooks://wzzs/illustrations/{image_id}/original` | JPEG 原图 |
| `userbooks://wzzs/reports/style-report` | 现有构图、线条、灰度、色彩分析 |
| `userbooks://wzzs/reports/index-guide` | 索引字段与覆盖范围 |
| `userbooks://wzzs/reports/index-audit` | 最终校验报告 |

`v01` 表示第 01 卷，`s01` 表示蛇足篇第 1 卷，对应 TXT 第 30 卷。插图 ID 沿用图库中的卷 ID 加书内序号，例如 `v01_05`。新增数据时应保留已经引用的 ID。

**二创考据。** 从 `v01` 卷目录进入 `v01_05` 插图记录，读它的 `placement.insertionContextUri`。现有总表给出的插入行是第 83 行，因此会链接到第 75–91 行。插入行描述 EPUB 版面在 TXT 中的对应位置。判断插图具体描绘了哪段情节时，结合画面说明、章节名和实际正文。遇到只标为「章内」的记录，可用 `chapterLabel` 在正文里核对，服务会把行号和行段链接留空。

**插图风格采集。** 先读报告的「构图语法」或「黑白技法」，再从分卷图目挑几张缩略图，观察景别、人物站位、主光和灰度分布。需要核对线条或网点时打开原图。风格报告的部分统计早于最终校验，数字以当前总表和最终校验报告为准。报告正文保留已有的相对文件链接，MCP 内请使用目录里的资源 URI。

## 看一次实际协议

把下面的命令粘贴到终端。每行是一条 MCP JSON-RPC 消息，`id` 用于匹配响应。

```sh
python3 <仓库路径>/tools/userbooks/mcp.py <<'JSONL'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"local-demo","version":"1.0.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"resources/list"}
{"jsonrpc":"2.0","id":3,"method":"resources/templates/list"}
{"jsonrpc":"2.0","id":4,"method":"resources/read","params":{"uri":"userbooks://wzzs/illustrations/v01_05"}}
JSONL
```

`resources/list` 给出少量有标题、有描述的固定入口。`resources/templates/list` 给出可填写的 URI 模式。实际的卷 ID 和图 ID 由读到的目录提供。`resources/read` 给出真实内容，结构化记录是 `application/json` 的 `text`，JPEG 是 `image/jpeg` 的 Base64 `blob`。

按人物、构图或地点跨卷找资料时，需要额外的检索能力。可以先通过实际使用积累查询样例，再加入只读工具，例如 `search_illustrations(query, volume, type, limit)`。工具返回少量命中和资源 URI，之后仍用同一个 URI 读取记录或原图。
