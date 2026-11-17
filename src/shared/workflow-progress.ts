import { pluralEn } from './plural-en'

export interface ChapterWorkProgress {
  from: number
  to: number
  completed: number
  current?: number
  currentTo?: number
  currentStartedAt?: number
  phase: 'generating' | 'validating' | 'saving' | 'complete'
}

export function chapterProgressText(progress: ChapterWorkProgress, text: (zh: string, en: string) => string): string {
  const total = progress.to - progress.from + 1
  const count = text(`已校验 ${progress.completed} / ${total} 章`, `${progress.completed} / ${total} ${pluralEn(total, 'chapter')} validated`)
  if (progress.phase === 'saving') return `${count} · ${text('正在保存', 'Saving')}`
  if (progress.phase === 'complete') return `${count} · ${text('已保存', 'Saved')}`
  if (progress.current === undefined) return count
  if (progress.currentTo && progress.currentTo !== progress.current) return `${count} · ${progress.phase === 'validating'
    ? text(`正在校验第 ${progress.current}–${progress.currentTo} 章`, `Validating chapters ${progress.current}–${progress.currentTo}`)
    : text(`正在生成第 ${progress.current}–${progress.currentTo} 章`, `Generating chapters ${progress.current}–${progress.currentTo}`)}`
  return `${count} · ${progress.phase === 'validating'
    ? text(`正在校验第 ${progress.current} 章`, `Validating chapter ${progress.current}`)
    : text(`正在生成第 ${progress.current} 章`, `Generating chapter ${progress.current}`)}`
}
