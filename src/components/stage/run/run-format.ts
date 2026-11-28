import type { Locale } from '../../../i18n/types'

type Text = (zh: string, en: string) => string

/** 时刻只到分钟，例如 21:26；没有时间时为空，时间无法解析时写一条短横。 */
export function clockTime(at: string | Date | undefined, locale: Locale): string {
  if (!at) return ''
  const time = new Date(at)
  return Number.isNaN(time.getTime()) ? '—' : time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })
}

/** 步骤耗时：不到一分钟写秒，否则写分与秒。 */
export function stepDuration(startedAt: string | undefined, completedAt: string | undefined, text: Text): string {
  if (!startedAt || !completedAt) return ''
  const seconds = Math.max(0, Math.round((Date.parse(completedAt) - Date.parse(startedAt)) / 1000))
  if (seconds < 60) return text(`${seconds} 秒`, `${seconds}s`)
  const minutes = Math.floor(seconds / 60)
  return text(`${minutes} 分 ${seconds % 60} 秒`, `${minutes}m ${seconds % 60}s`)
}

/** 调用记录里常见用途的说法；其余照原样显示。 */
const PURPOSES: Record<string, [string, string]> = {
  'character-architecture-manifest': ['规划角色身份', 'Plan character identities'],
  'character-architecture-details': ['生成角色详情', 'Generate character profiles'],
  'generate-global-config': ['生成作品设定', 'Generate book setup'],
  'generate-global-config-replacement': ['校正作品设定', 'Correct book setup'],
  'generate-global-guidance-replacement': ['校正创作指导', 'Correct writing guidance'],
  'generate-field-core-outline': ['生成核心大纲', 'Generate core outline'],
  'review-chapter-rebuild': ['重新整理审稿报告', 'Rebuild review report'],
  'analyze-writing-style': ['分析文风', 'Analyze writing style'],
  'import-inference': ['反推作品设定', 'Infer book setup'],
  'import-chapter-blueprints': ['反推章节蓝图', 'Infer chapter blueprints'],
  generation: ['生成', 'Generation'],
  'chapter-draft': ['写正文', 'Chapter draft'],
  'chapter-draft-short-outline': ['写细纲', 'Chapter outline'],
  'chapter-draft-continuation': ['续写正文', 'Draft continuation'],
  'chapter-draft-condense': ['压缩正文', 'Draft condensing'],
  'review-chapter': ['审稿', 'Review'],
  'chapter-review': ['审稿', 'Review'],
  'refine-draft': ['修稿', 'Revision'],
  'refine-from-review': ['按审稿修稿', 'Revision from review'],
  'character-state': ['角色状态', 'Character state'],
  'finalized-character-state': ['角色状态', 'Character state'],
  'chapter-blueprint-directory': ['生成蓝图', 'Blueprints'],
  'generate-core-seed': ['生成故事前提', 'Generate story premise'],
  'generate-world-building': ['世界观', 'World-building'],
  'generate-plot-outline': ['情节大纲', 'Plot outline'],
  'planning-material-character-extraction': ['提取角色卡', 'Character extraction'],
  'plot-tree-snapshot': ['剧情树', 'Plot tree'],
}

export function callPurpose(purpose: string, text: Text): string {
  const chapter = /^plot-outline:chapter:(\d+):(normal|compact)$/u.exec(purpose)
  if (chapter) return text(`第 ${chapter[1]} 章大纲${chapter[2] === 'compact' ? '（重建）' : ''}`, `Chapter ${chapter[1]} outline${chapter[2] === 'compact' ? ' (rebuild)' : ''}`)
  const known = PURPOSES[purpose]
  return known ? text(...known) : purpose || '—'
}

/** 统计数字：大数按本地习惯缩写（21.4万 / 21.4K），没有上报时写一条短横。 */
export function compactNumber(value: number | null, locale: Locale): string {
  if (value === null) return '—'
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}
