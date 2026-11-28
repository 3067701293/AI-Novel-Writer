/** Bounded, replayable display events. Preview text never enters the completion channel. */
export function purposeLabel(purpose = '') {
  const chapter = /^plot-outline:chapter:(\d+):(normal|compact)$/u.exec(purpose)
  if (chapter) return `第 ${chapter[1]} 章大纲${chapter[2] === 'compact' ? '（重建）' : ''}`
  return ({ 'character-architecture-manifest': '角色身份规划', 'character-architecture-details': '角色详情',
    'generate-world-building': '世界观', 'generate-core-seed': '故事前提', 'chapter-draft': '章节正文',
    'chapter-draft-short-outline': '章节细纲', 'chapter-review': '审稿', 'review-chapter': '审稿',
    'chapter-blueprint-directory': '章节蓝图' })[purpose] ?? '生成候选'
}

const LABELS = { queued: '等待调度', claimed: '任务已领取', starting: '启动 Codex', accepted: 'Codex 已接受', generating: '收到模型活动',
  retrying: 'Codex 正在重试',
  output: '收到候选输出', validating: '校验候选', returned: '候选已交回书童', failed: '请求失败', cancelled: '请求已中止', interrupted: '连接已中断' }
export function progressLine(task, progress, heartbeat = false) {
  const time = new Date(progress.at).toLocaleTimeString('zh-CN', { hour12: false })
  const elapsed = Math.max(0, Math.floor((progress.at - (progress.startedAt ?? task.createdAt)) / 1000))
  const duration = `${Math.floor(elapsed / 60)}分${String(elapsed % 60).padStart(2, '0')}秒`
  return `[${time}] ${task.platform} · ${purposeLabel(task.purpose)} · ${LABELS[progress.phase]} · 已用 ${duration}`
    + (progress.codex ? ` · ${progress.codex.model} · ${progress.codex.effort ?? '推理强度未报告'}${progress.codex.reroutedModel ? ` · 改派至 ${progress.codex.reroutedModel}` : ''}` : '')
    + (progress.outputChars ? ` · ${progress.outputChars} 字符` : '')
    + (heartbeat ? ` · ${progress.lastModelEventAt === null ? '尚无模型事件' : `最近模型事件 ${Math.max(0, Math.floor((progress.at - progress.lastModelEventAt) / 1000))} 秒前`}` : '')
}

export function createTaskProgress(state, task, publish, log, { now = Date.now } = {}) {
  const previous = task.progress
  const value = { version: 1, taskId: task.id, workflowId: task.workflowId, purpose: task.purpose ?? '', attempt: task.attempts,
    sequence: previous?.sequence ?? 0, at: now(), startedAt: null, phase: 'queued', lastModelEventAt: null, lastOutputAt: null,
    outputChars: 0, preview: '', previewTruncated: false, events: previous?.events ?? [], codexFrames: previous?.codexFrames ?? [] }
  let lastPublish = 0, lastSaved = 0
  const emit = (force = false) => {
    value.at = now()
    if (!force && value.at - lastPublish < 250) return
    lastPublish = value.at
    task.progress = structuredClone(value)
    if (force || value.at - lastSaved >= 5000) {
      try { state.save(); lastSaved = value.at } catch { /* Telemetry cannot fail a writing request. */ }
    }
    try { publish(task.progress) } catch { /* A disconnected display is not a failed completion. */ }
  }
  const update = (phase = value.phase, { modelEvent = false, preview, codex, codexRpc } = {}) => {
    value.at = now()
    if (modelEvent) value.lastModelEventAt = value.at
    if (typeof preview === 'string') {
      const visible = preview.replace(/<think>[\s\S]*?(?:<\/think>|$)/giu, '').replace(/^[\s\S]*?<\/think>/iu, '').replace(/<\/?think>/giu, '')
      value.lastOutputAt = value.at; value.outputChars = visible.length
      value.previewTruncated = visible.length > 32_768
      // Keep the prefix: it preserves tag boundaries and identifies the chapter being previewed.
      value.preview = visible.slice(0, 32_768)
    }
    const settingsChanged = codex && (!value.codex || value.codex.model !== codex.model || value.codex.effort !== codex.effort
      || value.codex.effortSource !== codex.effortSource || value.codex.reroutedModel !== codex.reroutedModel)
    if (settingsChanged) value.codex = codex
    const changed = settingsChanged || value.phase !== phase || value.sequence === 0 || value.attempt !== previous?.attempt && value.events.at(-1)?.attempt !== value.attempt
    if (['starting', 'claimed'].includes(phase) && value.startedAt === null) value.startedAt = value.at
    value.phase = phase
    if (codexRpc) {
      value.sequence++
      value.codexFrames = [...value.codexFrames, { ...codexRpc, sequence: value.sequence, at: value.at, attempt: value.attempt }].slice(-24)
    }
    if (changed) {
      value.sequence++
      value.events = [...value.events, { sequence: value.sequence, at: value.at, attempt: value.attempt, phase,
        ...(settingsChanged ? { codex } : {}) }].slice(-48)
      try { log(progressLine(task, value)) } catch { /* Display only. */ }
    }
    emit(changed || Boolean(codexRpc))
  }
  return { update, flush: () => emit(true), heartbeat: () => {
    value.at = now(); task.progress = structuredClone(value)
    try { publish(task.progress); log(progressLine(task, value, true)) } catch { /* Display only. */ }
  } }
}
