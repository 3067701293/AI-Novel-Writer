/** Display-only relay telemetry. It never authorizes a creative commit. */
export const RELAY_PHASES = ['queued', 'claimed', 'starting', 'accepted', 'generating', 'retrying', 'output', 'validating', 'returned', 'failed', 'cancelled', 'interrupted'] as const
export type RelayPhase = typeof RELAY_PHASES[number]
export interface CodexExecution {
  model: string
  effort: string | null
  effortSource: 'explicit' | 'thread' | 'unknown'
  reroutedModel?: string
}
type CodexRpcMethod = 'thread/start' | 'turn/start'
type CodexRpcResult = { model?: string; reasoningEffort?: string | null; thread?: { id: string }; turn?: { id: string; status?: string } }
type CodexRpcExcerpt =
  | { direction: 'out'; method: 'thread/start'; frame: { id: number; method: 'thread/start'; params: { model: string } } }
  | { direction: 'out'; method: 'turn/start'; frame: { id: number; method: 'turn/start'; params: { threadId: string; effort?: string | null } } }
  | { direction: 'in'; method: CodexRpcMethod; frame: { id: number; result: CodexRpcResult } | { id: number; error: { code: number } } }
export type CodexRpcRecord = CodexRpcExcerpt & { sequence: number; at: number; attempt: number }
export const MAX_CODEX_RPC_RECORDS = 24

export interface RelayProgressEvent {
  sequence: number
  at: number
  attempt: number
  phase: RelayPhase
  codex?: CodexExecution
}
export interface RelayProgressSnapshot {
  version: 1
  taskId: string
  workflowId: string | null
  purpose: string
  attempt: number
  sequence: number
  at: number
  startedAt: number | null
  phase: RelayPhase
  lastModelEventAt: number | null
  lastOutputAt: number | null
  outputChars: number
  preview: string
  previewTruncated: boolean
  codex?: CodexExecution
  events: RelayProgressEvent[]
  codexFrames?: CodexRpcRecord[]
}

const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const timestamp = (value: unknown): value is number | null => value === null || integer(value)
const phase = (value: unknown): value is RelayPhase => RELAY_PHASES.includes(value as RelayPhase)
const codexValue = (value: unknown): value is string => typeof value === 'string' && /^[\w./:-]{1,120}$/u.test(value)
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

export function parseCodexRpcRecord(value: unknown): CodexRpcRecord | undefined {
  if (!object(value)) return
  const { sequence, at, attempt, direction, method, frame } = value
  if (!integer(sequence) || sequence === 0 || !integer(at) || at > 8.64e15 || !integer(attempt)
    || (method !== 'thread/start' && method !== 'turn/start') || !object(frame) || !integer(frame.id)) return
  const meta = { sequence, at, attempt }
  const id = frame.id
  if (direction === 'out' && frame.method === method && object(frame.params)) {
    const { model, threadId, effort } = frame.params
    if (method === 'thread/start' && codexValue(model)) return { ...meta, direction, method, frame: { id, method, params: { model } } }
    if (method === 'turn/start' && codexValue(threadId) && (effort === undefined || effort === null || codexValue(effort))) {
      return { ...meta, direction, method, frame: { id, method, params: { threadId, ...(effort !== undefined ? { effort } : {}) } } }
    }
  }
  if (direction !== 'in') return
  if (object(frame.error) && typeof frame.error.code === 'number' && Number.isSafeInteger(frame.error.code)) {
    return { ...meta, direction, method, frame: { id, error: { code: frame.error.code } } }
  }
  if (!object(frame.result)) return
  const { model, reasoningEffort, thread, turn } = frame.result
  const result: CodexRpcResult = {}
  if (method === 'thread/start') {
    if (codexValue(model)) result.model = model
    if (reasoningEffort === null || codexValue(reasoningEffort)) result.reasoningEffort = reasoningEffort
    if (object(thread) && codexValue(thread.id)) result.thread = { id: thread.id }
  } else if (object(turn) && codexValue(turn.id)) {
    result.turn = { id: turn.id, ...(codexValue(turn.status) ? { status: turn.status } : {}) }
  }
  return { ...meta, direction, method, frame: { id, result } }
}

export function parseCodexExecution(value: unknown): CodexExecution | undefined {
  if (!value || typeof value !== 'object') return
  const { model, effort, effortSource, reroutedModel } = value as Record<string, unknown>
  if (effortSource !== 'explicit' && effortSource !== 'thread' && effortSource !== 'unknown') return
  if (!codexValue(model) || (effort !== null && !codexValue(effort)) || (effort === null) !== (effortSource === 'unknown')
    || (reroutedModel !== undefined && !codexValue(reroutedModel))) return
  return { model, effort, effortSource, ...(reroutedModel ? { reroutedModel } : {}) }
}

export function codexExecutionText(codex: CodexExecution, text: (zh: string, en: string) => string): string {
  const source = codex.effortSource === 'explicit' ? text(`${codex.effort}（已指定）`, `${codex.effort} (requested)`)
    : codex.effortSource === 'thread' ? text(`${codex.effort}（Codex 线程回报）`, `${codex.effort} (Codex thread)`)
      : text('推理强度未报告', 'Reasoning effort not reported')
  return [codex.model, source, ...(codex.reroutedModel ? [text(`Codex 改派至 ${codex.reroutedModel}`, `Codex rerouted to ${codex.reroutedModel}`)] : [])].join(' · ')
}

/** Bound and validate the local extension before it crosses IPC or enters history. */
export function parseRelayProgress(value: unknown): RelayProgressSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  if (item.version !== 1 || typeof item.taskId !== 'string' || !/^[\w-]{1,100}$/u.test(item.taskId)
    || !(item.workflowId === null || typeof item.workflowId === 'string' && /^[\w:.-]{1,200}$/u.test(item.workflowId))
    || typeof item.purpose !== 'string' || !/^[\w:.-]{0,160}$/u.test(item.purpose)
    || !integer(item.attempt) || !integer(item.sequence) || !integer(item.at) || !timestamp(item.startedAt)
    || !phase(item.phase) || !timestamp(item.lastModelEventAt) || !timestamp(item.lastOutputAt)
    || !integer(item.outputChars) || typeof item.preview !== 'string' || item.preview.length > 32_768
    || typeof item.previewTruncated !== 'boolean' || !Array.isArray(item.events) || item.events.length > 48) return null
  let previous = 0
  const events: RelayProgressEvent[] = []
  for (const raw of item.events) {
    if (!raw || typeof raw !== 'object' || !integer(raw.sequence) || raw.sequence <= previous || raw.sequence > item.sequence
      || !integer(raw.at) || !integer(raw.attempt) || !phase(raw.phase)) return null
    previous = raw.sequence
    events.push({ sequence: raw.sequence, at: raw.at, attempt: raw.attempt, phase: raw.phase, codex: parseCodexExecution(raw.codex) })
  }
  // Only visible agent replies are previewed; tagged thoughts are never displayed or persisted here.
  const preview = item.preview.replace(/<think>[\s\S]*?(?:<\/think>|$)/giu, '').replace(/^[\s\S]*?<\/think>/iu, '').replace(/<\/?think>/giu, '')
  const codexFrames: CodexRpcRecord[] = []
  if (Array.isArray(item.codexFrames) && item.codexFrames.length <= MAX_CODEX_RPC_RECORDS) {
    for (const raw of item.codexFrames) {
      const frame = parseCodexRpcRecord(raw)
      if (frame && frame.sequence <= item.sequence && frame.sequence > (codexFrames.at(-1)?.sequence ?? 0)) codexFrames.push(frame)
    }
  }
  return { version: 1, taskId: item.taskId, workflowId: item.workflowId as string | null, purpose: item.purpose,
    attempt: item.attempt, sequence: item.sequence, at: item.at, startedAt: item.startedAt, phase: item.phase,
    lastModelEventAt: item.lastModelEventAt, lastOutputAt: item.lastOutputAt, outputChars: item.outputChars,
    preview, previewTruncated: item.previewTruncated, codex: parseCodexExecution(item.codex), events,
    ...(codexFrames.length ? { codexFrames } : {}) }
}

export function relayPhaseText(phase: RelayPhase, text: (zh: string, en: string) => string): string {
  const labels: Record<RelayPhase, [string, string]> = {
    queued: ['等待转发站调度', 'Queued at the relay'], starting: ['正在启动 Codex', 'Starting Codex'],
    claimed: ['任务已领取，等待处理结果', 'Task claimed; awaiting the result'],
    accepted: ['Codex 已接受请求', 'Codex accepted the request'], generating: ['模型正在处理，等待候选输出', 'Model activity received; waiting for candidate output'],
    retrying: ['Codex 正在重试上游请求', 'Codex is retrying the upstream request'],
    output: ['正在接收候选文本', 'Receiving candidate text'], validating: ['转发站正在校验候选', 'Relay is validating the candidate'],
    returned: ['候选已交回，等待书童校验与保存', 'Candidate returned; awaiting desktop validation and saving'],
    failed: ['本次请求失败', 'Request failed'],
    cancelled: ['请求已中止', 'Request stopped'], interrupted: ['转发站连接已中断', 'Relay connection interrupted'],
  }
  return text(...labels[phase])
}
