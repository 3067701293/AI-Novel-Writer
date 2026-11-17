#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { ProjectClient, parseOptions } from './client.mjs'

const targetSchema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['config', 'architecture', 'characters', 'blueprint', 'draft'] },
    section: { type: 'string', enum: ['premise', 'worldbuilding', 'synopsis'] },
    chapterNumber: { type: 'integer', minimum: 1 },
  },
  required: ['kind'], additionalProperties: false,
}
const tools = [
  {
    name: 'connect_project',
    description: '连接配置中指定的小说，返回会话及章节索引。切换或重新打开作品后需重新连接并重读材料。仅操作书童当前打开且与配置路径一致的小说。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read_project_document',
    description: '读取数据库中的最新小说资料及 revision。config=故事配置；architecture=前提/世界观/大纲；characters=完整角色名单及稳定ID；blueprint/draft 需 chapterNumber。draft 返回最新版本正文。讨论和改动前先读取，勿假定磁盘有故事文件。',
    inputSchema: { type: 'object', properties: { target: targetSchema }, required: ['target'], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'commit_project_changes',
    description: '把作者授权的故事修改作为一次原子提交保存；写入同一项目数据库并刷新书童。每项须带读取时的 expectedRevision，冲突时整批拒绝。config/blueprint 的 value 是字段补丁；architecture/draft 是完整文本；characters 是完整 entries 数组（保留原 characterId，新建使用 draft:UUID，关系保留目标ID）。只编辑明确要求的字段。正文新增草稿版本，保留旧稿和定稿。operationId 使用唯一标识，网络重试复用相同ID和请求。提交成功才表示保存完成。不会调用模型。',
    inputSchema: {
      type: 'object',
      properties: {
        operationId: { type: 'string', minLength: 1, maxLength: 150 },
        reason: { type: 'string', minLength: 1, maxLength: 2000 },
        changes: { type: 'array', minItems: 1, maxItems: 50, items: {
          type: 'object', properties: {
            target: targetSchema, expectedRevision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            value: { description: '字段补丁、完整文本或角色 entries 数组，取决于 target.kind' },
          }, required: ['target', 'expectedRevision', 'value'], additionalProperties: false,
        } },
      },
      required: ['operationId', 'reason', 'changes'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'list_project_changes',
    description: '查看经共享服务提交的修改历史；before 为上一页末尾的 sequence，limit 最多100。现有书童草稿版本继续保留。',
    inputSchema: { type: 'object', properties: {
      before: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 100 },
    }, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_project_change',
    description: '读取一次共享提交的修改前快照和保存收据，用于核对或准备新的恢复修改。',
    inputSchema: { type: 'object', properties: { operationId: { type: 'string' } }, required: ['operationId'], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
]

const { options } = parseOptions(process.argv.slice(2))
const client = new ProjectClient(options.project, options['connection-file'])
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
async function handle(message) {
  const { id, method, params } = message
  if (id === undefined || id === null) return
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: {
      protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(params?.protocolVersion)
        ? params.protocolVersion : '2025-06-18',
      capabilities: { tools: {} }, serverInfo: { name: 'shutong-project', version: '0.1.0' },
      instructions: '书童共享小说项目服务。先连接并阅读实际资料，在作者授权范围内讨论和编辑。保存用 commit_project_changes；数据库是已提交事实源。未采纳的脑暴不要当作故事事实。此服务不调用模型，也不自动定稿。',
    } })
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools } })
  if (method !== 'tools/call') return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
  try {
    const args = params?.arguments ?? {}
    let result
    switch (params?.name) {
      case 'connect_project': result = await client.connect(); break
      case 'read_project_document': result = await client.call('read', { target: args.target }); break
      case 'commit_project_changes': result = await client.call('commit', { request: args }); break
      case 'list_project_changes': result = await client.call('history', args); break
      case 'get_project_change': result = await client.call('change', args); break
      default: throw new Error('Unknown tool')
    }
    send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] } })
  } catch (error) {
    send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: error.message }] } })
  }
}
let queue = Promise.resolve()
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return
  let message
  try { message = JSON.parse(line); if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error() }
  catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return }
  queue = queue.then(() => handle(message)).catch(() => {
    send({ jsonrpc: '2.0', id: message.id ?? null, error: { code: -32603, message: 'Internal error' } })
  })
})
