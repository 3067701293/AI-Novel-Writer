import { codexRelayOrigin, type CodexRelayError, type CodexRelayModel, type CodexRelaySettingsResult } from '../../src/shared/codex-relay-settings'

const option = (value: unknown): value is string => typeof value === 'string' && /^[\w./:-]{1,120}$/u.test(value)
const optional = (value: unknown): value is string | null => value === null || option(value)
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

const errors = new Map<string, CodexRelayError>([
  ['CHATGPT_LOGIN_REQUIRED', 'login_required'],
  ['CODEX_MODEL_UNAVAILABLE', 'model_unavailable'],
  ['CODEX_EFFORT_UNAVAILABLE', 'effort_unavailable'],
  ['CODEX_CONFIG_CHANGED', 'config_changed'],
])

function readModel(value: unknown): CodexRelayModel | null {
  if (!record(value)) return null
  const { id, model, displayName, isDefault, efforts } = value
  if (!option(id) || !option(model) || typeof displayName !== 'string' || displayName.length > 180
    || typeof isDefault !== 'boolean' || !(efforts === null || (Array.isArray(efforts) && efforts.length <= 30 && efforts.every(option)))) return null
  return { id, model, displayName, isDefault, efforts }
}

export async function exchangeCodexRelaySettings(baseUrl: string, selection?: unknown): Promise<CodexRelaySettingsResult> {
  const origin = codexRelayOrigin(baseUrl)
  if (!origin) return { ok: false, error: 'unavailable' }
  if (selection !== undefined && (!record(selection) || !optional(selection.model) || !optional(selection.effort))) {
    return { ok: false, error: 'invalid_response' }
  }
  let response: Response
  try {
    response = await fetch(`${origin}/api/codex/settings`, {
      redirect: 'error', signal: AbortSignal.timeout(35_000),
      ...(selection === undefined ? {} : { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ model: selection.model, effort: selection.effort }) }),
    })
  } catch { return { ok: false, error: 'offline' } }
  if (response.status === 404) return { ok: false, error: 'outdated' }
  const body: unknown = await response.json().catch(() => null)
  if (!record(body)) return { ok: false, error: 'invalid_response' }
  if (!response.ok) return { ok: false, error: errors.get(String(body.error).split(':')[0]) ?? 'unavailable' }
  if (body.mode === 'manual' || body.mode === 'cli') return { ok: true, settings: { mode: body.mode } }
  if (body.mode !== 'app-server' || !optional(body.model) || !optional(body.effort) || !Array.isArray(body.models) || body.models.length > 500) {
    return { ok: false, error: 'invalid_response' }
  }
  const models = body.models.map(readModel).filter((model): model is CodexRelayModel => model !== null)
  return { ok: true, settings: { mode: 'app-server', model: body.model, effort: body.effort, models } }
}
