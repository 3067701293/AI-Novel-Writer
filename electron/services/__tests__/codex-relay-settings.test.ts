import { afterEach, describe, expect, it, vi } from 'vitest'
import { exchangeCodexRelaySettings } from '../codex-relay-settings'

afterEach(() => vi.unstubAllGlobals())

describe('desktop Codex relay settings', () => {
  it('limits requests to Codex loopback URLs and saves to the configured port', async () => {
    const settings = { mode: 'app-server', model: 'test', effort: 'high', models: [
      { id: 'test', model: 'test', displayName: 'Test', isDefault: true, efforts: ['high'] },
    ] }
    const fetch = vi.fn(async () => Response.json(settings))
    vi.stubGlobal('fetch', fetch)
    for (const endpoint of ['https://example.com/codex/v1', 'http://127.0.0.1:8787/claude/v1', 'http://127.0.0.1:8787/codex/v1?target=test']) {
      expect(await exchangeCodexRelaySettings(endpoint)).toEqual({ ok: false, error: 'unavailable' })
    }
    expect(fetch).not.toHaveBeenCalled()
    const selection = { model: 'test', effort: 'high' }
    expect(await exchangeCodexRelaySettings('http://localhost:18878/codex/v1', selection)).toEqual({ ok: true, settings })
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:18878/api/codex/settings', expect.objectContaining({ method: 'PUT',
      redirect: 'error', headers: { Origin: 'http://127.0.0.1:18878', 'Content-Type': 'application/json' }, body: JSON.stringify(selection) }))
  })

  it('distinguishes an old relay, an offline relay, and an unsupported effort', async () => {
    const fetch = vi.fn<(...args: unknown[]) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ error: 'NOT_FOUND' }, { status: 404 }))
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce(Response.json({ error: 'CODEX_EFFORT_UNAVAILABLE' }, { status: 422 }))
    vi.stubGlobal('fetch', fetch)
    const endpoint = 'http://127.0.0.1:8787/codex/v1'
    expect(await exchangeCodexRelaySettings(endpoint)).toEqual({ ok: false, error: 'outdated' })
    expect(await exchangeCodexRelaySettings(endpoint)).toEqual({ ok: false, error: 'offline' })
    expect(await exchangeCodexRelaySettings(endpoint, { model: 'test', effort: 'high' })).toEqual({ ok: false, error: 'effort_unavailable' })
  })
})
