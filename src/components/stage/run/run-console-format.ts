import { codexExecutionText, relayPhaseText } from '../../../shared/relay-progress'
import type { WorkflowCodexRpc, WorkflowTrace, WorkflowTraceEvent } from '../../../stores/workflow-trace-store'
import { callPurpose } from './run-format'
type Text = (zh: string, en: string) => string

export const traceTime = (at: number, locale: string) => new Date(at).toLocaleTimeString(locale, { hour12: false })
export function traceEventMessage(event: WorkflowTraceEvent, text: Text): string {
  if (event.kind === 'relay' && event.phase) return [callPurpose(event.purpose ?? '', text), relayPhaseText(event.phase, text),
    text(`第 ${event.attempt ?? 1} 次执行`, `Execution ${event.attempt ?? 1}`),
    ...(event.codex ? [codexExecutionText(event.codex, text)] : [])].join(' · ')
  if (event.kind === 'status') return ({ completed: text('工作流已完成，保存步骤已结束', 'Workflow complete; save steps finished'),
    failed: text('工作流已停止，请查看保留的候选与恢复入口', 'Workflow stopped; inspect retained candidates and recovery actions'),
    cancelled: text('已按请求中止，已有候选与检查点仍保留', 'Stopped as requested; candidates and checkpoints are retained'),
    cancelling: text('正在中止', 'Stopping'), paused: text('已暂停', 'Paused'), waiting: text('等待确认', 'Needs confirmation'),
    running: text('运行中', 'Running'), idle: text('尚未开始', 'Not started') })[event.message ?? ''] ?? event.message ?? ''
  return event.message ?? ''
}
export function formatTraceLog(trace: WorkflowTrace, text: Text, locale: string): string {
  return [trace.title, `${text('开始时间', 'Started')}: ${new Date(trace.createdAt).toLocaleString(locale)}`,
    ...[...trace.events].sort((a, b) => a.at - b.at).map(event => `[${traceTime(event.at, locale)}] ${traceEventMessage(event, text)}`),
    '', `${text('运行标识', 'Run ID')}: ${trace.runId}`, `${text('请求标识', 'Request IDs')}: ${Object.keys(trace.relaySequences).join(', ')}`].join('\n')
}

export function codexDebugLabel(record: WorkflowCodexRpc, text: Text): string {
  const direction = record.direction === 'out' ? text('发送', 'Sent') : text('收到', 'Received')
  const omittedEffort = record.direction === 'out' && record.method === 'turn/start' && !Object.hasOwn(record.frame.params, 'effort')
  return [`${direction} ${record.method} #${record.frame.id}`, callPurpose(record.purpose, text),
    text(`第 ${record.attempt} 次执行`, `Execution ${record.attempt}`), `${text('任务', 'Task')} ${record.taskId}`,
    ...(omittedEffort ? [text('params.effort 缺省', 'params.effort omitted')] : [])].join(' · ')
}

export function formatCodexDebugLog(records: WorkflowCodexRpc[], text: Text): string {
  return records.map(record => `[${new Date(record.at).toISOString()}] [DEBUG] ${codexDebugLabel(record, text)}\n${JSON.stringify(record.frame, null, 2)}`).join('\n\n')
}
