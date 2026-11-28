import fs from 'node:fs/promises'
import { readFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { findCodexModel, runCodex } from './codex-app-server.mjs'

export function probeCodex(config) {
  return runCodex('', { ...config, timeoutMinutes: 0.5 }, { cwd: tmpdir(), probe: true })
}

export async function codexSettings(configPath, selection) {
  const original = await fs.readFile(configPath, 'utf8').catch(error => {
    if (error.code === 'ENOENT') throw new Error('CODEX_CONFIG_MISSING')
    throw error
  })
  const data = JSON.parse(original)
  const config = data.channels?.codex
  if (config?.mode !== 'app-server') return { mode: config?.mode ?? 'manual' }
  if (typeof config.command !== 'string' || !config.command) throw new Error('INVALID_CHANNEL_CONFIG')
  if (selection !== undefined && (!selection || ![selection.model, selection.effort].every(value => value === null ||
    typeof value === 'string' && value.length > 0 && value.length <= 120))) throw new Error('INVALID_CODEX_SELECTION')
  const probe = await probeCodex(config)
  if (selection !== undefined) {
    const selected = findCodexModel(probe.models, selection.model)
    if (!selected) throw new Error('CODEX_MODEL_UNAVAILABLE')
    if (selection.effort && !selected.efforts?.includes(selection.effort)) throw new Error('CODEX_EFFORT_UNAVAILABLE')
    if (selection.model) config.model = selected.model
    else delete config.model
    if (selection.effort) config.effort = selection.effort
    else delete config.effort

    const temp = `${configPath}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600, flush: true })
      if (readFileSync(configPath, 'utf8') !== original) throw new Error('CODEX_CONFIG_CHANGED')
      renameSync(temp, configPath)
    } finally { await fs.rm(temp, { force: true }) }
  }
  return { mode: config.mode, model: config.model ?? null, effort: config.effort ?? null,
    planType: probe.planType, models: probe.models }
}
