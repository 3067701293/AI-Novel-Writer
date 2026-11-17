import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

export function serveMcp({ port = 8787, platform } = {}) {
  const workerId = randomUUID(), leases = new Map(), base = `http://127.0.0.1:${port}`
  const schema = properties => ({ type: 'object', properties, additionalProperties: false })
  const text = { type: 'string' }, taskId = { task_id: text }, workflowId = { workflow_id: text }
  const tools = [
    ['list_tasks', '列出本通道任务，包括需在书童重试的中断记录。', schema(workflowId)],
    ['get_next_task', '独占领取下一条任务，返回租约与完整提示词。', schema(workflowId)],
    ['wait_for_task', '等待本工作流的下一条任务或书童保存后的完成信号。暂无任务不等于完成。', schema({ ...workflowId, timeout_seconds: { type: 'number', minimum: 1, maximum: 55 } })],
    ['get_task', '只读查看任务；先用 claim_task 领取才能提交。', { ...schema(taskId), required: ['task_id'] }],
    ['claim_task', '独占领取指定任务，拒绝重复领取。', { ...schema(taskId), required: ['task_id'] }],
    ['renew_task', '延长自己持有的任务租约。', { ...schema(taskId), required: ['task_id'] }],
    ['release_task', '释放自己领取的任务。', { ...schema(taskId), required: ['task_id'] }],
    ['submit_result', '校验并交回成品；无效 JSON 可以更正后重交。', { ...schema({ ...taskId, content: text, lease_token: text }), required: ['task_id', 'content'] }],
    ['list_workflows', '列出本通道工作流及书童报告的状态。', schema({})],
    ['get_workflow', '查看工作流；completed 表示书童已完成保存。', { ...schema(workflowId), required: ['workflow_id'] }],
  ].map(([name, description, inputSchema]) => ({ name, description, inputSchema }))
  const request = async (route, input, workflow) => {
    const url = new URL(route, base)
    if (platform) url.searchParams.set('platform', platform)
    if (workflow) url.searchParams.set('workflow_id', workflow)
    const response = await fetch(url, { ...(input === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }), signal: AbortSignal.timeout(60_000) })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error ?? `HTTP_${response.status}`)
    if (data.task?.leaseToken) leases.set(data.task.id, data.task.leaseToken)
    return data
  }
  const call = async (name, args) => {
    const id = encodeURIComponent(args.task_id ?? ''), token = args.lease_token ?? leases.get(args.task_id)
    if (name === 'list_tasks') return request('/api/tasks', undefined, args.workflow_id)
    if (name === 'list_workflows') return request('/api/workflows')
    if (name === 'get_workflow') return request(`/api/workflows/${encodeURIComponent(args.workflow_id ?? '')}`)
    if (name === 'get_task') return request(`/api/tasks/${id}`)
    if (name === 'claim_task') return request(`/api/tasks/${id}/claim`, { workerId })
    if (name === 'get_next_task' || name === 'wait_for_task') return request('/api/next', { workerId, wait: name === 'wait_for_task' ? args.timeout_seconds ?? 50 : 0 }, args.workflow_id)
    if (name === 'renew_task' || name === 'release_task') return request(`/api/tasks/${id}/${name === 'renew_task' ? 'renew' : 'release'}`, { leaseToken: token })
    if (name === 'submit_result') return request(`/api/tasks/${id}/result`, { leaseToken: token, content: args.content })
    throw new Error('UNKNOWN_TOOL')
  }
  const send = value => process.stdout.write(JSON.stringify(value) + '\n')
  createInterface({ input: process.stdin }).on('line', async line => {
    if (!line.trim()) return
    let msg
    try { msg = JSON.parse(line); if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new Error() }
    catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return }
    if (msg.id === undefined || msg.id === null) return
    const reply = result => send({ jsonrpc: '2.0', id: msg.id, result })
    if (msg.method === 'initialize') return reply({ protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(msg.params?.protocolVersion) ? msg.params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'shutong-relay', version: '0.2.0' },
      instructions: '用户说“完成本次工作流”时，领取任务，记住 workflowId，按提示词写出成品并 submit_result；继续用 wait_for_task(workflow_id) 处理同一工作流。只有书童报告 workflow.status=completed 才说明整次完成并已保存。暂无任务时继续等；failed/cancelled/interrupted 说明需要恢复或用户处理，不得声称完成。不得处理无关工作流，不改小说文件。长任务用 renew_task 续租。用户叫停时释放未完成任务。' })
    if (msg.method === 'ping') return reply({})
    if (msg.method === 'tools/list') return reply({ tools })
    if (msg.method !== 'tools/call') return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } })
    try { reply({ content: [{ type: 'text', text: JSON.stringify(await call(msg.params?.name, msg.params?.arguments ?? {}), null, 2) }] }) }
    catch (e) { reply({ isError: true, content: [{ type: 'text', text: e.cause?.code === 'ECONNREFUSED' ? '转发站未运行，请先启动 relay.mjs serve。' : e.message }] }) }
  })
}
