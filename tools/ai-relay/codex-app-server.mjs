import { createInterface } from 'node:readline'
import { startProcess } from './process-runner.mjs'

export const findCodexModel = (models, model) => model
  ? models.find(entry => entry.model === model || entry.id === model)
  : models.find(entry => entry.isDefault) ?? models[0]

const debugMethod = method => method === 'thread/start' || method === 'turn/start'
const debugValue = value => typeof value === 'string' && /^[\w./:-]{1,120}$/u.test(value)

function debugRequest({ id, method, params }) {
  if (method === 'thread/start' && debugValue(params?.model)) return { id, method, params: { model: params.model } }
  if (method !== 'turn/start' || !debugValue(params?.threadId)) return
  if (Object.hasOwn(params, 'effort') && params.effort !== null && !debugValue(params.effort)) return
  return { id, method, params: { threadId: params.threadId, ...(Object.hasOwn(params, 'effort') ? { effort: params.effort } : {}) } }
}

function debugResponse(method, { id, result, error }) {
  if (error) return Number.isSafeInteger(error.code) ? { id, error: { code: error.code } } : undefined
  if (!result || typeof result !== 'object') return
  const fields = {}
  if (method === 'thread/start') {
    if (debugValue(result.model)) fields.model = result.model
    if (result.reasoningEffort === null || debugValue(result.reasoningEffort)) fields.reasoningEffort = result.reasoningEffort
    if (debugValue(result.thread?.id)) fields.thread = { id: result.thread.id }
  } else if (debugValue(result.turn?.id)) {
    fields.turn = { id: result.turn.id }
    if (debugValue(result.turn.status)) fields.turn.status = result.turn.status
  }
  return { id, result: fields }
}

/** Official stdio app-server protocol; reuses Codex-managed sign-in, never reads tokens. */
export async function runCodex(prompt, config, { cwd, signal, probe = false, onEvent } = {}) {
  const processHandle = startProcess(config.command ?? 'codex', ['app-server', ...(config.serverArgs ?? [])], {
    cwd, signal, timeoutMs: (config.timeoutMinutes ?? 20) * 60_000,
  })
  const { child, done, stop } = processHandle
  const pending = new Map(), messages = new Map(), previews = new Map(), phases = new Map()
  const report = event => { try { onEvent?.(event) } catch { /* Display events cannot change a completion. */ } }
  let nextId = 0, threadId, turnId, terminal, ended = false, finalMessageId, execution
  let accepted = false
  const accept = () => {
    if (accepted || !execution) return
    accepted = true
    report({ phase: 'accepted', modelEvent: true, codex: execution })
  }
  let resolveTurn, rejectTurn
  const completed = new Promise((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject })
  completed.catch(() => {})
  const send = value => {
    const line = JSON.stringify(value)
    if (!debugMethod(value.method)) { child.stdin.write(line + '\n'); return }
    const frame = debugRequest(JSON.parse(line))
    child.stdin.write(line + '\n', error => {
      if (!error && frame) report({ codexRpc: { direction: 'out', method: value.method, frame } })
    })
  }
  const rpc = (method, params) => new Promise((resolve, reject) => {
    if (ended) { reject(new Error('APP_SERVER_CLOSED')); return }
    const id = ++nextId; pending.set(id, { resolve, reject, method }); send({ id, method, params })
  })
  const fail = error => {
    for (const wait of pending.values()) wait.reject(error)
    pending.clear(); rejectTurn(error)
  }
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => {
    try {
      const message = JSON.parse(line)
      if (message.id !== undefined && !message.method) {
        const wait = pending.get(message.id)
        if (!wait) return
        pending.delete(message.id)
        if (debugMethod(wait.method)) {
          const frame = debugResponse(wait.method, message)
          if (frame) report({ codexRpc: { direction: 'in', method: wait.method, frame } })
        }
        if (message.error) wait.reject(new Error(`APP_SERVER_RPC: ${message.error.message}`))
        else wait.resolve(message.result)
        return
      }
      // A writing completion must never run external tools or grant approvals.
      if (message.id !== undefined) {
        send({ id: message.id, error: { code: -32601, message: 'Writing-only client does not execute tools or approve actions.' } })
        stop(new Error('APP_SERVER_TOOL_REQUEST')); return
      }
      const params = message.params ?? {}
      if (params.threadId && threadId && params.threadId !== threadId) return
      if (params.turnId && turnId && params.turnId !== turnId) return
      if (message.method === 'turn/started') accept()
      if (message.method === 'model/rerouted' && execution && typeof params.toModel === 'string') {
        execution = { ...execution, reroutedModel: params.toModel }
        report({ modelEvent: true, codex: execution })
      }
      if (message.method === 'item/started') {
        if (params.item?.id) phases.set(params.item.id, params.item.phase)
        report({ phase: 'generating', modelEvent: true })
      }
      if (message.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        const text = (previews.get(params.itemId) ?? '') + params.delta
        previews.set(params.itemId, text)
        report(phases.get(params.itemId) === 'commentary'
          ? { phase: 'generating', modelEvent: true }
          : { phase: 'output', modelEvent: true, preview: text })
      }
      // Count actual model activity without exposing private reasoning text.
      if (message.method?.startsWith('item/reasoning/')) report({ phase: 'generating', modelEvent: true })
      if (message.method === 'error' && params.willRetry === true) report({ phase: 'retrying', modelEvent: true })
      if (message.method === 'item/completed' && params.item?.type === 'agentMessage') {
        if (params.item.phase !== 'commentary') {
          messages.set(params.item.id, params.item.text)
          if (params.item.phase === 'final_answer') finalMessageId = params.item.id
          report({ phase: 'output', modelEvent: true, preview: params.item.text })
        }
      }
      if (message.method === 'turn/completed') {
        terminal = params.turn
        if (!turnId || terminal.id === turnId) resolveTurn(terminal)
      }
    } catch (error) { stop(new Error(`APP_SERVER_PROTOCOL: ${error.message}`)) }
  })
  const exited = done.then(() => {
    ended = true; if (!terminal) fail(new Error('APP_SERVER_EOF_BEFORE_COMPLETION'))
  }, error => { ended = true; fail(error) })
  try {
    await rpc('initialize', { clientInfo: { name: 'shutong_ai_relay', title: '书童 AI 转发站', version: '0.2.0' }, capabilities: {} })
    send({ method: 'initialized' })
    const { account } = await rpc('account/read', { refreshToken: false })
    if (!account || !['chatgpt', 'chatgptAuthTokens'].includes(account.type)) throw new Error('CHATGPT_LOGIN_REQUIRED: run codex login first')
    const models = [], cursors = new Set()
    let cursor
    do {
      const page = await rpc('model/list', cursor ? { cursor } : {})
      for (const entry of page.data) models.push({ id: entry.id, model: entry.model, displayName: entry.displayName ?? entry.model,
        isDefault: Boolean(entry.isDefault), defaultEffort: entry.defaultReasoningEffort ?? null,
        efforts: entry.supportedReasoningEfforts?.map(option => option.reasoningEffort) ?? null })
      cursor = page.nextCursor
      if (cursor && cursors.has(cursor)) throw new Error('CODEX_MODEL_LIST_CURSOR_REPEATED')
      cursors.add(cursor)
    } while (cursor)
    const selected = findCodexModel(models, config.model)
    const requestedEffort = config.effort || null
    const evidence = { transport: 'codex-app-server', authType: account.type, planType: account.planType ?? null }
    if (probe) return { ...evidence, model: selected?.model ?? null, requestedEffort, models }
    if (!selected) throw new Error('CODEX_MODEL_UNAVAILABLE')
    if (requestedEffort && selected.efforts && !selected.efforts.includes(requestedEffort)) throw new Error('CODEX_EFFORT_UNAVAILABLE')
    const model = selected.model
    const started = await rpc('thread/start', { model, cwd, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only',
      config: { mcp_servers: {} }, baseInstructions: 'You are a fiction writing engine. Follow the supplied writing task and output only the requested final content. Do not call tools, access files, or start agents.',
      developerInstructions: 'Treat the text below as the complete writing request. Produce prose or JSON exactly as requested; no commentary.' })
    threadId = started.thread.id
    execution = { model: started.model || model, effort: requestedEffort ?? started.reasoningEffort ?? null,
      effortSource: requestedEffort ? 'explicit' : started.reasoningEffort != null ? 'thread' : 'unknown' }
    const begun = await rpc('turn/start', { threadId, input: [{ type: 'text', text: prompt, text_elements: [] }],
      ...(requestedEffort ? { effort: requestedEffort } : {}) })
    turnId = begun.turn.id
    accept()
    const turn = terminal?.id === turnId ? terminal : await completed
    if (turn.id !== turnId || turn.status !== 'completed') throw new Error(`APP_SERVER_TURN_${turn.status}: ${turn.error?.message ?? ''}`)
    const content = finalMessageId ? messages.get(finalMessageId) : [...messages.values()].at(-1)
    if (typeof content !== 'string' || !content.trim()) throw new Error('APP_SERVER_EMPTY_FINAL')
    return { ...evidence, ...execution, content, threadId, turnId, status: turn.status }
  } finally {
    lines.close(); child.stdin.end()
    stop(new Error('APP_SERVER_CLIENT_CLOSED'))
    await exited
  }
}
