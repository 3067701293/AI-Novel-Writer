export const DEFAULT_CODEX_RELAY_URL = 'http://127.0.0.1:8787/codex/v1'

/** The relay's settings API uses its canonical IPv4 loopback origin. */
export function codexRelayOrigin(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl)
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || !/^\/codex\/v1\/?$/u.test(url.pathname) || url.username || url.password || url.search || url.hash) return null
    return `http://127.0.0.1${url.port ? `:${url.port}` : ''}`
  } catch { return null }
}

export interface CodexRelaySelection {
  model: string | null
  effort: string | null
}

export interface CodexRelayModel {
  id: string
  model: string
  displayName: string
  isDefault: boolean
  efforts: string[] | null
}

export type CodexRelaySettings =
  | ({ mode: 'app-server'; models: CodexRelayModel[] } & CodexRelaySelection)
  | { mode: 'cli' | 'manual' }

export type CodexRelayError = 'offline' | 'outdated' | 'invalid_response' | 'unavailable' | 'login_required'
  | 'model_unavailable' | 'effort_unavailable' | 'config_changed'

export type CodexRelaySettingsResult =
  | { ok: true; settings: CodexRelaySettings }
  | { ok: false; error: CodexRelayError }
