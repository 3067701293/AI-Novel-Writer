/** Display-only relay telemetry. It never authorizes a creative commit. */
export const RELAY_PHASES = ['queued', 'claimed', 'starting', 'accepted', 'generating', 'retrying', 'output', 'validating', 'returned', 'failed', 'cancelled', 'interrupted'] as const
export type RelayPhase = typeof RELAY_PHASES[number]
export interface RelayProgressEvent {
  sequence: number
  at: number
  attempt: number
  phase: RelayPhase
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
  events: RelayProgressEvent[]
}

const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const timestamp = (value: unknown): value is number | null => value === null || integer(value)
const phase = (value: unknown): value is RelayPhase => RELAY_PHASES.includes(value as RelayPhase)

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
    events.push({ sequence: raw.sequence, at: raw.at, attempt: raw.attempt, phase: raw.phase })
  }
  // Only visible agent replies are previewed; tagged thoughts are never displayed or persisted here.
  const preview = item.preview.replace(/<think>[\s\S]*?(?:<\/think>|$)/giu, '').replace(/^[\s\S]*?<\/think>/iu, '').replace(/<\/?think>/giu, '')
  return { version: 1, taskId: item.taskId, workflowId: item.workflowId as string | null, purpose: item.purpose,
    attempt: item.attempt, sequence: item.sequence, at: item.at, startedAt: item.startedAt, phase: item.phase,
    lastModelEventAt: item.lastModelEventAt, lastOutputAt: item.lastOutputAt, outputChars: item.outputChars,
    preview, previewTruncated: item.previewTruncated, events }
}

export function relayPhaseText(phase: RelayPhase, text: (zh: string, en: string) => string): string {
  const labels: Record<RelayPhase, [string, string]> = {
    queued: ['等待转发站调度', 'Queued at the relay'], starting: ['正在启动 Codex', 'Starting Codex'],
    claimed: ['任务已领取，等待处理结果', 'Task claimed; awaiting the result'],
    accepted: ['Codex 已接受请求', 'Codex accepted the request'], generating: ['模型正在处理，等待候选输出', 'Model activity received; waiting for candidate output'],
    retrying: ['Codex 正在重试上游请求', 'Codex is retrying the upstream request'],
    output: ['正在接收候选文本', 'Receiving candidate text'], validating: ['转发站正在校验候选', 'Relay is validating the candidate'],
    returned: ['候选已交回，等待书童校验与保存', 'Candidate returned; awaiting desktop validation and saving'],
    failed: ['本次请求失败，已有候选已保留', 'Request failed; existing candidate retained'],
    cancelled: ['请求已中止', 'Request stopped'], interrupted: ['转发站连接已中断', 'Relay connection interrupted'],
  }
  return text(...labels[phase])
}
