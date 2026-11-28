import { codexExecutionText, relayPhaseText } from '../../../shared/relay-progress'
import { chapterProgressText } from '../../../shared/workflow-progress'
import type { WorkflowRun } from '../../../stores/workflow-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { ACTIVE_RUN_STATUSES } from '../../run/run-output'
import { useRunNow } from './use-run-clock'
import { elapsedText } from './run-activity-format'
import { pluralEn } from '../../../shared/plural-en'
import { useWorkflowTraceStore } from '../../../stores/workflow-trace-store'
import { Button } from '../../ui/Button'

/** Live clocks distinguish transport liveness from actual upstream model activity. */
export function RunActivity({ run }: { run: WorkflowRun }) {
  const text = useLocaleStore(state => state.text)
  const live = ACTIVE_RUN_STATUSES.has(run.status)
  const now = useRunNow(live)
  const step = run.steps[run.currentStepIndex]
  const acknowledged = useWorkflowTraceStore(state => state.entries[`${run.projectSession?.projectId ?? ''}:${run.id}`]?.quietAcknowledgedAt ?? 0)
  const diagnostics = step?.generationActivity?.diagnostics
  const relay = diagnostics?.relay
  const end = !live && run.completedAt ? Date.parse(run.completedAt) : now
  const since = (at: number | null | undefined) => at == null ? text('尚无', 'None yet') : text(`${elapsedText(now - at, text)}前`, `${elapsedText(now - at, text)} ago`)
  const lastResponse = diagnostics?.lastResponseMs == null ? null : diagnostics.startedAt + diagnostics.lastResponseMs
  const lastOutput = relay ? relay.lastOutputAt : diagnostics?.lastOutputMs == null ? null : diagnostics.startedAt + diagnostics.lastOutputMs
  const lastModel = relay ? relay.lastModelEventAt : lastOutput
  const quietSince = lastModel ?? relay?.startedAt ?? diagnostics?.startedAt
  const quiet = live && run.status === 'running' && relay?.phase !== 'queued' && quietSince !== undefined && quietSince !== null
    && now - quietSince >= 120_000 && now - acknowledged >= 120_000 && !diagnostics?.endReason
  const work = step?.workProgress
  const state = run.status === 'waiting' ? text('等待你确认后继续', 'Waiting for your confirmation')
    : run.status === 'paused' ? text('已暂停', 'Paused')
      : run.status === 'cancelling' ? text('正在中止，保留已有候选与检查点', 'Stopping; retaining candidates and checkpoints')
        : work?.phase === 'saving' ? text('正在保存已校验的大纲', 'Saving the validated outline')
          : diagnostics?.endReason === 'completed' && live ? text('模型回复已完成，正在校验与保存', 'Model reply complete; validating and saving')
            : relay ? relayPhaseText(relay.phase, text) : step?.generationActivity ? text('请求已发起，等待模型回复', 'Request sent; waiting for the model') : text('正在准备本步骤', 'Preparing this step')
  return (
    <section className="run-activity" aria-label={text('运行状态', 'Run status')}>
      {live && <p className="run-activity-state">{state}</p>}
      {work && <p className="run-activity-progress">{chapterProgressText(live ? work : {
        ...work, current: undefined, currentTo: undefined, phase: work.phase === 'complete' ? 'complete' : 'generating',
      }, text)}</p>}
      <dl className="run-activity-times">
        <div><dt>{text('总耗时', 'Total elapsed')}</dt><dd>{elapsedText(end - (Date.parse(run.createdAt) || end), text)}</dd></div>
        {step?.startedAt && <div><dt>{text('本步骤', 'This step')}</dt><dd>{elapsedText((step.completedAt ? Date.parse(step.completedAt) : end) - Date.parse(step.startedAt), text)}</dd></div>}
        {live && work?.currentStartedAt && <div><dt>{text('本章耗时', 'Current chapter')}</dt><dd>{elapsedText(now - work.currentStartedAt, text)}</dd></div>}
        {live && diagnostics && <div><dt>{text('本次请求', 'This request')}</dt><dd>{elapsedText(now - diagnostics.startedAt, text)}</dd></div>}
        {live && <>
          <div><dt>{text('最近连接响应', 'Last connection response')}</dt><dd>{since(lastResponse)}</dd></div>
          <div><dt>{text('最近模型活动', 'Last model activity')}</dt><dd>{since(lastModel)}</dd></div>
          <div><dt>{text('最近候选输出', 'Last candidate output')}</dt><dd>{since(lastOutput)}</dd></div>
        </>}
      </dl>
      {relay?.codex && <p className="run-note">{codexExecutionText(relay.codex, text)}</p>}
      {relay && <p className="run-note">{text(`本次请求已接收 ${relay.outputChars} 字符`, `${relay.outputChars} ${pluralEn(relay.outputChars, 'character')} received`)} · {relay.attempt > 0
        ? text(`第 ${relay.attempt} 次执行`, `Execution ${relay.attempt}`) : text('尚未开始执行', 'Not executed yet')}</p>}
      {quiet && <div className="run-quiet" role="status"><p>{text('已有一段时间未收到模型新活动。连接响应不代表生成进度；可以继续等待，或中止并保留已有结果。',
        'No new model activity for a while. Connection responses do not prove generation progress. You can keep waiting or stop and retain existing results.')}</p>
        <Button variant="text" size="sm" onClick={() => useWorkflowTraceStore.getState().acknowledgeQuiet(run,
          text('继续等待当前请求，未重新发送生成任务。', 'Continuing to wait for the current request; no new generation request was sent.'))}>{text('继续等待', 'Keep waiting')}</Button>
      </div>}
    </section>
  )
}
