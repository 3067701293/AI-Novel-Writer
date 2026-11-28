import type { WorkflowRun } from '../../../stores/workflow-store'
import { chapterProgressText } from '../../../shared/workflow-progress'
import { pluralEn } from '../../../shared/plural-en'

export function elapsedText(milliseconds: number, text: (zh: string, en: string) => string): string {
  const seconds = Number.isFinite(milliseconds) ? Math.max(0, Math.floor(milliseconds / 1000)) : 0
  return seconds < 60 ? text(`${seconds} 秒`, `${seconds}s`)
    : text(`${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`, `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`)
}

export function runProgressLabel(run: WorkflowRun, text: (zh: string, en: string) => string, compact = false): string {
  const work = run.steps[run.currentStepIndex]?.workProgress
  if (compact && work) return text(`${work.completed}/${work.to - work.from + 1} 章`, `${work.completed}/${work.to - work.from + 1} ch.`)
  if (work) return chapterProgressText(work, text)
  const done = run.steps.filter(step => step.status === 'completed' || step.status === 'skipped').length
  if (run.type === 'batch_generate') return compact ? text(`${done}/${run.steps.length} 章`, `${done}/${run.steps.length} ch.`)
    : text(`已完成 ${done} / ${run.steps.length} 章`, `${done} / ${run.steps.length} ${pluralEn(run.steps.length, 'chapter')} complete`)
  if (compact) return text(`${done}/${run.steps.length} 步`, `${done}/${run.steps.length} steps`)
  return text(`已完成 ${done} / ${run.steps.length} 步`, `${done} / ${run.steps.length} steps complete`)
}
