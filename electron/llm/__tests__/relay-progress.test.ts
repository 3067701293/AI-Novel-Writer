import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpenAIProvider } from '../openai-provider'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { GenerationTransportDiagnostics } from '../../../src/shared/generation-contract'
import { relayProgressFixture } from '../../../src/shared/__tests__/relay-progress.fixture'

const model = { baseUrl: 'http://127.0.0.1:8787/codex/v1', modelName: 'codex-relay', apiKey: 'local', provider: 'openai', protocol: 'openai', maxTokens: 1000 } as ModelProfile
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
afterEach(() => vi.unstubAllGlobals())
describe('local relay display channel', () => {
  it('delivers live preview and activity before completion without adding preview to the authoritative content', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const diagnostics: GenerationTransportDiagnostics[] = []
    const chunks: string[] = [], onDone = vi.fn(), onError = vi.fn()
    const encoder = new TextEncoder()
    const progress = relayProgressFixture({ codexFrames: [{ at: Date.now(), sequence: 2, attempt: 1,
      direction: 'out', method: 'turn/start', frame: { id: 5, method: 'turn/start', params: { threadId: 'test-thread', effort: 'high' } } }] })
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream<Uint8Array>({ async start(controller) {
      controller.enqueue(encoder.encode(frame({ shutong_progress: progress })))
      await gate
      controller.enqueue(encoder.encode(frame({ choices: [{ delta: { content: '正式候选全文' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'))
      controller.close()
    } })))
    vi.stubGlobal('fetch', fetch)
    const pending = new OpenAIProvider().generateStream(model, [{ role: 'user', content: '写大纲' }], {
      temperature: undefined, maxTokens: 1000, conversationId: 'workflow-root', purpose: 'plot-outline:chapter:5:normal',
      signal: new AbortController().signal, visibleOnly: true, onChunk: chunk => chunks.push(chunk), onDone, onError,
      onDiagnostics: value => diagnostics.push(value),
    })
    await vi.waitFor(() => expect(diagnostics.at(-1)?.relay?.preview).toBe('候选预览'))
    expect(diagnostics.at(-1)?.relay?.codexFrames).toEqual(progress.codexFrames)
    expect(chunks).toEqual([])
    expect(onDone).not.toHaveBeenCalled()
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ headers: { 'x-shutong-workflow-id': 'workflow-root', 'x-shutong-purpose': 'plot-outline:chapter:5:normal' } })
    release(); await pending
    expect(chunks.join('')).toBe('正式候选全文')
    expect(onDone).toHaveBeenCalledWith('正式候选全文', undefined, 'stop')
    expect(onError).not.toHaveBeenCalled()
  })

  it.each(['remote', 'wrong-workflow', 'oversized'])('ignores %s telemetry while keeping ordinary completions working', async mode => {
    const progress = relayProgressFixture(mode === 'wrong-workflow' ? { workflowId: 'another-workflow' }
      : mode === 'oversized' ? { preview: 'x'.repeat(32_769) } : {})
    vi.stubGlobal('fetch', vi.fn(async () => new Response(frame({ shutong_progress: progress })
      + frame({ choices: [{ delta: { content: '成品' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n')))
    const diagnostics: GenerationTransportDiagnostics[] = [], onDone = vi.fn()
    await new OpenAIProvider().generateStream(mode === 'remote' ? { ...model, baseUrl: 'https://api.example/v1' } : model, [], {
      temperature: undefined, maxTokens: 1000, conversationId: 'workflow-root', signal: new AbortController().signal,
      onChunk: vi.fn(), onDone, onError: vi.fn(), onDiagnostics: value => diagnostics.push(value),
    })
    expect(diagnostics.every(value => !value.relay)).toBe(true)
    expect(onDone).toHaveBeenCalledWith('成品', undefined, 'stop')
  })

  it('retains a pending preview on a broken stream and never reports it as a successful result', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(frame({ shutong_progress: relayProgressFixture() }))))
    const onDone = vi.fn(), onError = vi.fn(), onChunk = vi.fn(), diagnostics: GenerationTransportDiagnostics[] = []
    await new OpenAIProvider().generateStream(model, [], { temperature: undefined, maxTokens: 1000, conversationId: 'workflow-root',
      signal: new AbortController().signal, visibleOnly: true, onDone, onError, onChunk, onDiagnostics: value => diagnostics.push(value) })
    expect(onDone).not.toHaveBeenCalled(); expect(onChunk).not.toHaveBeenCalled(); expect(onError).toHaveBeenCalled()
    expect(diagnostics.at(-1)?.relay?.preview).toBe('候选预览')
  })

  it('keeps the reason when the local relay rejects an unavailable model', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(frame({ error: { message: 'CODEX_MODEL_UNAVAILABLE', type: 'relay_error' } }))))
    const onDone = vi.fn(), diagnostics: GenerationTransportDiagnostics[] = []
    await new OpenAIProvider().generateStream(model, [], {
      temperature: undefined, maxTokens: 1000, conversationId: 'workflow-root',
      signal: new AbortController().signal, onChunk: vi.fn(), onDone, onError: vi.fn(),
      onDiagnostics: value => diagnostics.push(value),
    })
    expect(onDone).not.toHaveBeenCalled()
    expect(diagnostics.at(-1)).toMatchObject({ endReason: 'failed', errorCode: 'CODEX_MODEL_UNAVAILABLE' })
  })
})
