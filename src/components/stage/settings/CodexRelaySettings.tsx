import { useId, useState, type ReactNode } from 'react'
import { ipc } from '../../../services/ipc-client'
import { codexRelayOrigin, DEFAULT_CODEX_RELAY_URL, type CodexRelayError, type CodexRelaySelection, type CodexRelaySettings as RelaySettings } from '../../../shared/codex-relay-settings'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'

type Target = { modelId: string | null; origin: string }

export function CodexRelaySettings({ models }: { models: ModelProfile[] }) {
  const text = useLocaleStore(s => s.text)
  const [targetOrigin, setTargetOrigin] = useState('')
  const targets = new Map<string, Target>()
  for (const model of models) {
    const origin = codexRelayOrigin(model.baseUrl)
    if (origin && !targets.has(origin)) targets.set(origin, { origin, modelId: model.id })
  }
  const target = targets.get(targetOrigin) ?? targets.values().next().value
    ?? { modelId: null, origin: new URL(DEFAULT_CODEX_RELAY_URL).origin }
  return <div className="stage-set-card stage-codex-relay">
    <RelayEditor key={target.origin} target={target}>
      {targets.size > 1 && <label className="stage-codex-relay-target">
        {text('转发站地址', 'Relay address')}
        <select className="stage-select" value={target.origin} onChange={event => setTargetOrigin(event.target.value)}>
          {[...targets.keys()].map(origin => <option key={origin} value={origin}>{origin}</option>)}
        </select>
      </label>}
    </RelayEditor>
  </div>
}

function RelayEditor({ target, children }: { target: Target; children: ReactNode }) {
  const text = useLocaleStore(s => s.text)
  const modelId = useId()
  const effortId = useId()
  const [settings, setSettings] = useState<RelaySettings>()
  const [draft, setDraft] = useState<CodexRelaySelection>({ model: null, effort: null })
  const [busy, setBusy] = useState<'load' | 'save'>()
  const [saved, setSaved] = useState(false)
  const [error, setErrorCode] = useState<CodexRelayError>()
  const catalog = settings?.mode === 'app-server' ? settings : undefined
  const defaultModel = catalog?.models.find(model => model.isDefault) ?? catalog?.models[0]
  const activeModel = draft.model === null ? defaultModel : catalog?.models.find(model => model.model === draft.model)
  const efforts = activeModel?.efforts ?? []
  const dirty = !!catalog && (draft.model !== catalog.model || draft.effort !== catalog.effort)
  const errorText: Record<CodexRelayError, string> = {
    offline: text('连不上本机转发站。请启动转发站后刷新。', 'The local relay is unreachable. Start it and refresh.'),
    outdated: text('转发站还在运行旧版。请重启转发站后刷新。', 'This relay is still running an older version. Restart it and refresh.'),
    unavailable: text('转发站无法读取 Codex 设置。请检查转发站配置和终端日志。', 'The relay could not read Codex settings. Check its configuration and terminal log.'),
    invalid_response: text('转发站返回的设置无法读取。', 'The relay returned settings that could not be read.'),
    login_required: text('请在终端运行 codex login，再回来刷新。', 'Run codex login in a terminal, then refresh.'),
    model_unavailable: text('所选模型当前不可用。请刷新可用模型。', 'The selected model is unavailable. Refresh the model list.'),
    effort_unavailable: text('所选模型不支持这个推理强度。', 'The selected model does not support that reasoning effort.'),
    config_changed: text('转发站配置刚被修改。请刷新后重新选择。', 'The relay configuration changed. Refresh and choose again.'),
  }

  async function exchange(selection?: CodexRelaySelection) {
    if (busy) return
    setBusy(selection ? 'save' : 'load')
    setErrorCode(undefined)
    setSaved(false)
    try {
      const result = await ipc.invoke('llm:codex-relay-settings', target.modelId, selection)
      if (!result.ok) { setErrorCode(result.error); return }
      const next = result.settings
      if (next.mode === 'app-server') {
        const model = next.models.find(candidate => candidate.id === next.model)?.model ?? next.model
        setDraft({ model, effort: next.effort })
        setSettings({ ...next, model })
      } else setSettings(next)
      setSaved(selection !== undefined)
    } catch { setErrorCode('unavailable') }
    finally { setBusy(undefined) }
  }

  return <details onToggle={event => {
    if (event.currentTarget.open && !settings && !error) void exchange()
  }}>
    <summary>{text('Codex 转接设置', 'Codex relay settings')}</summary>
    <div className="stage-codex-relay-body">
      {children}
      <p className="stage-set-row-desc">{target.origin} · {text('设置用于此转发站收到的新请求。', 'Changes apply to new requests at this relay.')}</p>
      {settings && settings.mode !== 'app-server' && <p className="stage-set-row-desc">{text(
        `当前是 ${settings.mode} 模式。模型和推理强度由接手会话或 CLI 命令决定。`,
        `The current mode is ${settings.mode}. The receiving conversation or CLI command controls the model and reasoning effort.`,
      )}</p>}
      {catalog && <div className="stage-codex-relay-fields">
        <div className="stage-set-field">
          <label htmlFor={modelId}>{text('Codex 模型', 'Codex model')}</label>
          <select id={modelId} className="stage-select" value={draft.model ?? ''} disabled={!!busy} onChange={event => {
            setDraft({ model: event.target.value || null, effort: null })
            setSaved(false)
          }}>
            <option value="">{text('跟随 Codex 默认模型', 'Follow the Codex default')}{defaultModel ? ` (${defaultModel.model})` : ''}</option>
            {draft.model && !activeModel && <option value={draft.model}>{draft.model} · {text('当前不可用', 'unavailable')}</option>}
            {catalog.models.map(model => <option key={model.id} value={model.model}>{model.displayName === model.model ? model.model : `${model.displayName} (${model.model})`}</option>)}
          </select>
        </div>
        <div className="stage-set-field">
          <label htmlFor={effortId}>{text('推理强度', 'Reasoning effort')}</label>
          <select id={effortId} className="stage-select" value={draft.effort ?? ''} disabled={!!busy} onChange={event => {
            setDraft({ ...draft, effort: event.target.value || null })
            setSaved(false)
          }}>
            <option value="">{text('继承 Codex', 'Inherit from Codex')}</option>
            {draft.effort && !efforts.includes(draft.effort) && <option value={draft.effort}>{draft.effort} · {text('当前不可用', 'unavailable')}</option>}
            {efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}
          </select>
        </div>
      </div>}
      {error && <p className="stage-set-error" role="alert">{errorText[error]}</p>}
      <div className="stage-set-actions">
        <span className="stage-set-saved" role="status">{busy === 'load' ? text('正在读取…', 'Loading…') : saved ? text('转接设置已保存', 'Relay settings saved') : ''}</span>
        <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void exchange()}>{text('刷新可用模型', 'Refresh available models')}</Button>
        {catalog && <Button variant="primary" size="sm" disabled={!!busy || !dirty || !activeModel || (draft.effort !== null && !efforts.includes(draft.effort))} onClick={() => void exchange(draft)}>
          {busy === 'save' ? text('正在保存…', 'Saving…') : text('保存转接设置', 'Save relay settings')}
        </Button>}
      </div>
    </div>
  </details>
}
