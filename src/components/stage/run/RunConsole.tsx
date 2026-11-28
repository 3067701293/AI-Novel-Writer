import { useEffect, useRef, useState } from 'react'
import { Copy, Download, X } from 'lucide-react'
import { ipc } from '../../../services/ipc-client'
import { sameProjectSessionContext, projectSessionContextFromProject } from '../../../shared/project-session-context'
import { useProjectStore } from '../../../stores/project-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { useWorkflowTraceStore } from '../../../stores/workflow-trace-store'
import { ACTIVE_RUN_STATUSES } from '../../run/run-output'
import { Button } from '../../ui/Button'
import { toast } from '../../ui/Toast'
import { RunActivity } from './RunActivity'
import { codexDebugLabel, formatCodexDebugLog, formatTraceLog, traceEventMessage as message, traceTime as time } from './run-console-format'

type ConsoleTab = 'flow' | 'output' | 'log' | 'debug'
const TABS: { id: ConsoleTab; label: [string, string] }[] = [
  { id: 'flow', label: ['流程', 'Flow'] }, { id: 'output', label: ['实时输出', 'Live output'] }, { id: 'log', label: ['日志', 'Log'] },
  { id: 'debug', label: ['请求调试', 'Request debug'] },
]
const close = () => useStageStore.setState({ runConsole: null })
/** A resizable application panel, with no shell or command execution surface. */
export default function RunConsole() {
  const text = useLocaleStore(state => state.text)
  const locale = useLocaleStore(state => state.locale)
  const project = useProjectStore(state => state.currentProject)
  const selected = useStageStore(state => state.runConsole)
  const activeRuns = useWorkflowStore(state => state.activeRuns)
  const history = useWorkflowStore(state => state.history)
  const traces = useWorkflowTraceStore(state => state.entries)
  const persistenceError = useWorkflowTraceStore(state => state.persistenceError)
  const [tab, setTab] = useState<ConsoleTab>('flow')
  const [height, setHeight] = useState(330)
  const [filter, setFilter] = useState('')
  const [debugFilter, setDebugFilter] = useState('')
  const [follow, setFollow] = useState(true)
  const [copied, setCopied] = useState(false)
  const [exporting, setExporting] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const output = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; height: number } | null>(null)
  useEffect(() => { useWorkflowTraceStore.getState().hydrate() }, [])
  const currentRuns = project ? [...activeRuns, ...history].filter(run => run.projectSession?.projectId === project.id && run.projectPath === project.path) : []
  const currentTraces = project ? Object.values(traces).filter(trace => trace.projectId === project.id && trace.projectPath === project.path)
    .sort((a, b) => b.updatedAt - a.updatedAt) : []
  const runId = selected?.runId ?? currentRuns[0]?.id ?? currentTraces[0]?.runId
  const run = currentRuns.find(candidate => candidate.id === runId)
  const trace = currentTraces.find(candidate => candidate.runId === runId)
  const step = run?.steps[run.currentStepIndex]
  const preview = trace?.previewPending ? trace.preview : step?.result || trace?.preview || ''
  const pendingPreview = trace?.previewPending || Boolean(run && ACTIVE_RUN_STATUSES.has(run.status))
  const options = [...new Map([...currentRuns.map(candidate => [candidate.id, candidate.title] as const),
    ...currentTraces.map(candidate => [candidate.runId, candidate.title] as const)]).entries()]
  useEffect(() => {
    if (run && !trace) useWorkflowTraceStore.getState().record(run)
  }, [run, trace])
  useEffect(() => {
    if (follow && output.current) output.current.scrollTop = output.current.scrollHeight
  }, [preview, trace?.events.length, trace?.codexFrames, follow, tab])
  if (!project || !selected || selected.projectKey !== project.path) return null
  const live = run && ACTIVE_RUN_STATUSES.has(run.status)
  const canStop = live && run.status !== 'cancelling' && sameProjectSessionContext(run.projectSession, projectSessionContextFromProject(project))
  const events = trace?.events.filter(event => tab === 'log' || event.kind !== 'log').sort((a, b) => a.at - b.at) ?? []
  const search = tab === 'debug' ? debugFilter : filter
  const query = search.trim().toLocaleLowerCase()
  const rows = query ? events.filter(event => message(event, text).toLocaleLowerCase().includes(query)) : events
  const debugRecords = tab === 'debug' ? trace?.codexFrames ?? [] : []
  const debugRows = query ? debugRecords.filter(record => `${codexDebugLabel(record, text)} ${JSON.stringify(record.frame)}`.toLocaleLowerCase().includes(query)) : debugRecords
  const transcript = tab === 'debug' ? formatCodexDebugLog(debugRows, text) : trace ? formatTraceLog(trace, text, locale) : ''
  const copyText = tab === 'output' ? preview : transcript
  const copy = async () => {
    try { await navigator.clipboard.writeText(copyText); setCopied(true) }
    catch { toast.error(text('复制失败，请选中文字后复制。', 'Could not copy. Select the text and copy it manually.')) }
  }
  const exportLog = async () => {
    if (!transcript) return
    const frozen = transcript
    setExporting(true)
    try {
      const grant = await ipc.invoke('dialog:select-export-directory')
      if (!grant) return
      const filename = `${tab === 'debug' ? 'shutong-codex-debug' : 'shutong-run'}-${Date.now()}.txt`
      const result = await ipc.invoke('fs:grant-write-file', grant.grantId, filename, frozen)
      if (!result.success) throw new Error('RUN_LOG_EXPORT_FAILED')
      toast.success(text('运行日志已导出。', 'Run log exported.'))
    } catch { toast.error(text('运行日志导出失败，请重试。', 'Could not export the run log. Please try again.')) }
    finally { setExporting(false) }
  }
  const resize = (next: number) => setHeight(Math.max(190, Math.min(next, Math.min(650, (panel.current?.parentElement?.clientHeight ?? 800) * 0.65))))
  return (
    <section ref={panel} className="run-console" style={{ height }} aria-label={text('运行详情', 'Run details')}>
      <div role="separator" tabIndex={0} aria-label={text('调整运行详情高度', 'Resize run details')} aria-orientation="horizontal"
        aria-valuemin={190} aria-valuemax={650} aria-valuenow={Math.round(height)} className="run-console-resize"
        onPointerDown={event => { drag.current = { y: event.clientY, height }; event.currentTarget.setPointerCapture(event.pointerId) }}
        onPointerMove={event => { if (drag.current) resize(drag.current.height + drag.current.y - event.clientY) }}
        onPointerUp={event => { drag.current = null; event.currentTarget.releasePointerCapture(event.pointerId) }}
        onPointerCancel={() => { drag.current = null }}
        onKeyDown={event => { if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); resize(height + (event.key === 'ArrowUp' ? 30 : -30)) } }} />
      <header className="run-console-head">
        <h2>{text('运行详情', 'Run details')}</h2>
        <select className="pi-input" aria-label={text('选择运行记录', 'Select run record')} value={runId ?? ''}
          onChange={event => { useStageStore.setState({ runConsole: { projectKey: project.path, runId: event.target.value } }); setCopied(false) }}>
          {options.length ? options.map(([id, title]) => <option key={id} value={id}>{title}</option>) : <option value="">{text('暂无记录', 'No records')}</option>}
        </select>
        {canStop && <Button variant="text" size="sm" onClick={() => useWorkflowStore.getState().cancelWorkflow(run.id)}>{text('中止并保留已有结果', 'Stop and retain existing results')}</Button>}
        <Button variant="icon" size="sm" aria-label={text('收起运行详情', 'Close run details')} onClick={close}><X size={15} aria-hidden /></Button>
      </header>
      <div className="run-console-toolbar">
        <div role="tablist" aria-label={text('运行详情页面', 'Run detail pages')}>
          {TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
            onClick={() => { setTab(item.id); setCopied(false) }}>{text(...item.label)}</button>)}
        </div>
        <input className="pi-input" aria-label={text('筛选运行日志', 'Filter run log')} placeholder={text('筛选记录', 'Filter records')} value={search}
          onChange={event => (tab === 'debug' ? setDebugFilter : setFilter)(event.target.value)} />
        <label className="run-console-follow"><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} />{text('跟随最新', 'Follow latest')}</label>
        <Button variant="text" size="sm" disabled={!copyText} onClick={() => void copy()}><Copy size={13} aria-hidden />{copied ? text('已复制', 'Copied') : text('复制', 'Copy')}</Button>
        <Button variant="text" size="sm" disabled={!transcript || exporting} onClick={() => void exportLog()}><Download size={13} aria-hidden />
          {tab === 'debug' ? text('导出调试日志', 'Export debug log') : text('导出日志', 'Export log')}</Button>
      </div>
      {persistenceError && <p className="run-quiet">{text('本地日志存储暂不可用，本次记录仍保留在内存中，可复制或导出。', 'Local log storage is unavailable. This session remains in memory and can be copied or exported.')}</p>}
      {!run && trace && <p className="run-note run-console-archive">{text('这是保存的运行快照，不能据此确认任务仍在运行。请从运行侧页检查候选与恢复入口。', 'This is a saved snapshot, not confirmation that work is still running. Check the run sheet for candidates and recovery actions.')}</p>}
      <div className="run-console-body" ref={output} role="tabpanel" aria-label={text(...TABS.find(item => item.id === tab)!.label)}
        onScroll={event => { const box = event.currentTarget; if (box.scrollHeight - box.scrollTop - box.clientHeight > 50) setFollow(false) }}>
        {tab === 'flow' && run && <RunActivity run={run} />}
        {tab === 'output' ? <>
          <p className="run-note">{pendingPreview ? text('候选预览 · 待完整校验与保存', 'Candidate preview · awaiting complete validation and saving')
            : text('本步骤输出 · 正式保存状态请查看流程记录', 'Step output · check the flow for formal save status')}</p>
          {trace?.previewTruncated && <p className="run-note">{text('预览仅显示前 32,768 字符，完整输出仍由原有流程校验。', 'Preview shows the first 32,768 characters; the full output is validated by the existing workflow.')}</p>}
          <pre className="run-console-preview">{preview || text('尚未收到候选正文。可在「流程」里查看连接与模型活动。', 'No candidate text yet. Check Flow for connection and model activity.')}</pre>
        </> : tab === 'debug' ? <>
          <p className="run-note">{text('转发站与 Codex app-server 交换的 JSON-RPC 摘录。仅保留模型、推理强度和请求关联字段。',
            'JSON-RPC excerpts exchanged between the relay and Codex app-server. Only model, reasoning effort, and correlation fields are kept.')}</p>
          <ol className="run-console-debug">{debugRows.map(record => <li key={`${record.taskId}:${record.sequence}`}>
            <div className="run-console-debug-meta"><time dateTime={new Date(record.at).toISOString()}>{time(record.at, locale)}.{String(record.at % 1000).padStart(3, '0')}</time>
              <span>{codexDebugLabel(record, text)}</span></div>
            <pre>{JSON.stringify(record.frame, null, 2)}</pre>
          </li>)}</ol>
          {!debugRows.length && <p className="run-note">{query ? text('没有匹配的记录。', 'No matching records.')
            : text('本次运行暂无请求帧。新版转发站处理新的 Codex 自动转接请求时会显示在这里。',
              'No request frames for this run yet. New automatic Codex requests appear here when handled by the updated relay.')}</p>}
        </> : <>
          <ol className="run-timeline">{rows.map(event => <li key={event.id} data-kind={event.kind}>
            <time dateTime={new Date(event.at).toISOString()}>{time(event.at, locale)}</time><span>{message(event, text)}</span>
          </li>)}</ol>
          {!rows.length && <p className="run-note">{filter ? text('没有匹配的记录。', 'No matching records.') : text('等待运行事件。已有步骤日志可在「诊断」里查看。', 'Waiting for run events. Existing step logs are available in Diagnostics.')}</p>}
          {tab === 'log' && trace?.diagnostics?.relay && <details className="run-console-technical"><summary>{text('请求标识与技术状态', 'Request identifiers and technical state')}</summary>
            <pre>{JSON.stringify({ taskId: trace.diagnostics.relay.taskId, workflowId: trace.diagnostics.relay.workflowId,
              attempt: trace.diagnostics.relay.attempt, sequence: trace.diagnostics.relay.sequence, phase: trace.diagnostics.relay.phase,
              errorCode: trace.diagnostics.errorCode }, null, 2)}</pre>
          </details>}
        </>}
      </div>
    </section>
  )
}
