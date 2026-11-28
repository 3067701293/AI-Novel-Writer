import { afterEach, expect, it, vi } from 'vitest'
import { finishRelayWorkflow, generationRelayWorkflowId, localRelayOrigin, relayWorkflowHeaders } from '../relay-workflow'

afterEach(() => vi.unstubAllGlobals())
it('sends metadata only to explicitly shaped loopback relay URLs', () => {
  for (const url of ['https://api.openai.com/v1', 'http://localhost:11434/v1', 'http://evil.example/codex/v1', 'http://user:password@127.0.0.1/codex/v1']) {
    expect(localRelayOrigin(url)).toBeNull()
    expect(relayWorkflowHeaders(url, 'root')).toEqual({})
  }
  expect(localRelayOrigin('http://127.0.0.1:8787/codex/v1')).toBe('http://127.0.0.1:8787')
})
it('groups physical requests by root and sends one explicit saved-workflow receipt per relay origin', async () => {
  const fetch = vi.fn(async (url: unknown, options?: RequestInit) => {
    expect(typeof url).toBe('string')
    expect(options?.method).toBe('POST')
    return new Response('{}')
  })
  vi.stubGlobal('fetch', fetch)
  relayWorkflowHeaders('http://127.0.0.1:8787/codex/v1', 'workflow')
  relayWorkflowHeaders('http://127.0.0.1:8787/claude/v1', 'workflow')
  expect(fetch).not.toHaveBeenCalled()
  expect(await finishRelayWorkflow('workflow', 'completed')).toEqual({ delivered: true })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({ status: 'completed' })
  expect(await finishRelayWorkflow('workflow', 'completed')).toEqual({ delivered: false })
})
it('retains undelivered receipts for retry without changing the saved author result', async () => {
  relayWorkflowHeaders('http://127.0.0.1:8787/codex/v1', 'retry')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
  expect(await finishRelayWorkflow('retry', 'failed')).toEqual({ delivered: false })
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  expect(await finishRelayWorkflow('retry', 'failed')).toEqual({ delivered: true })
})

it('keeps review, revision, and recheck independently finishable across one generation root', async () => {
  const fetch = vi.fn<(url: string) => Promise<Response>>(async () => new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  const baseUrl = 'http://127.0.0.1:8787/codex/v1'
  for (const [operation, runId] of [['review-chapter', 'review'], ['refine-from-review', 'revision'], ['review-chapter', 'recheck']]) {
    const id = generationRelayWorkflowId({ rootActionId: 'shared-root', runId }, operation)
    expect(relayWorkflowHeaders(baseUrl, id, operation)['x-shutong-workflow-id']).toBe(runId)
    expect(await finishRelayWorkflow(id, 'completed')).toEqual({ delivered: true })
  }
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    '/api/workflows/review/finish', '/api/workflows/revision/finish', '/api/workflows/recheck/finish',
  ])
  expect(generationRelayWorkflowId({ rootActionId: 'shared-root', runId: 'draft' }, 'draft-chapter')).toBe('shared-root')
})
