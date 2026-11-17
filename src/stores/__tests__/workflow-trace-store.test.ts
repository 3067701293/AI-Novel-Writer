import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkflowTraceStore } from '../workflow-trace-store'
import type { WorkflowRun } from '../workflow-store'
import { relayProgressFixture } from '../../shared/__tests__/relay-progress.fixture'
import { parseRelayProgress } from '../../shared/relay-progress'

const run = (id = 'run', projectId = 'book'): WorkflowRun => ({ id, title: '生成情节大纲', projectPath: `/novels/${projectId}`,
  projectSession: { projectId, projectPath: `/novels/${projectId}`, leaseId: 'lease' }, status: 'running', type: 'architecture_generation',
  uiLocale: 'zh-CN', writingLanguage: 'zh-CN', createdAt: new Date().toISOString(), currentStepIndex: 0, steps: [] })
const diagnostics = (relay = relayProgressFixture()) => ({ startedAt: Date.now(), elapsedMs: 4000, firstResponseMs: 20,
  lastResponseMs: 4000, lastOutputMs: null, phase: 'stream' as const, visibleEvents: 0, reasoningEvents: 0, relay })
let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) })
  useWorkflowTraceStore.setState({ entries: {}, persistenceError: false })
})
afterEach(() => { useWorkflowTraceStore.getState().flush(); vi.unstubAllGlobals() })

describe('bounded workflow display journal', () => {
  it('deduplicates replayed events while continuing to update preview and heartbeat timestamps', () => {
    const item = run(), value = diagnostics()
    useWorkflowTraceStore.getState().record(item)
    useWorkflowTraceStore.getState().activity(item, '大纲', value)
    useWorkflowTraceStore.getState().activity(item, '大纲', { ...value, relay: { ...value.relay, at: value.relay.at + 1000 } })
    const trace = Object.values(useWorkflowTraceStore.getState().entries)[0]
    expect(trace.events).toHaveLength(2)
    expect(trace.preview).toBe('候选预览')
    expect(trace.previewPending).toBe(true)
    useWorkflowTraceStore.getState().record({ ...item, status: 'failed' })
    expect(Object.values(useWorkflowTraceStore.getState().entries)[0].preview).toBe('候选预览')
  })

  it('keeps project identities separate and bounds record count, event count, message size and preview size', () => {
    for (let index = 0; index < 20; index++) useWorkflowTraceStore.getState().record(run(String(index)))
    expect(Object.values(useWorkflowTraceStore.getState().entries)).toHaveLength(12)
    const item = run('latest', 'other')
    for (let index = 0; index < 300; index++) useWorkflowTraceStore.getState().record(item, { at: Date.now(), kind: 'log', message: 'x'.repeat(1000) })
    useWorkflowTraceStore.getState().preview(item, 'x'.repeat(40_000), true)
    const trace = Object.values(useWorkflowTraceStore.getState().entries).find(entry => entry.projectId === 'other')!
    expect(trace.events).toHaveLength(240)
    expect(new Set(trace.events.map(event => event.id)).size).toBe(240)
    expect(trace.events.every(event => event.message!.length === 600)).toBe(true)
    expect(trace.preview.length).toBe(32_768); expect(trace.previewTruncated).toBe(true)
  })

  it('keeps in-memory progress usable if local history storage is unavailable', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('quota') } })
    useWorkflowTraceStore.getState().activity(run(), '大纲', diagnostics())
    expect(() => useWorkflowTraceStore.getState().flush()).not.toThrow()
    expect(useWorkflowTraceStore.getState().persistenceError).toBe(true)
    expect(Object.values(useWorkflowTraceStore.getState().entries)[0].preview).toBe('候选预览')
  })

  it('caps the persisted journal so it leaves storage available for unsaved writing drafts', () => {
    storage.set('author-unsaved-draft', '不能占用或改动作者草稿')
    for (let index = 0; index < 12; index++) {
      const item = run(`large-${index}`)
      for (let event = 0; event < 240; event++) useWorkflowTraceStore.getState().record(item, { at: Date.now(), kind: 'log', message: 'x'.repeat(600) })
      useWorkflowTraceStore.getState().preview(item, 'x'.repeat(32_768), true)
    }
    useWorkflowTraceStore.getState().flush()
    expect(storage.get('shutong-workflow-traces-v1')!.length).toBeLessThanOrEqual(250_000)
    expect(storage.get('author-unsaved-draft')).toBe('不能占用或改动作者草稿')
  })

  it('rehydrates saved snapshots as archived records without reviving a running job', async () => {
    useWorkflowTraceStore.getState().activity(run(), '大纲', diagnostics())
    useWorkflowTraceStore.getState().flush()
    vi.resetModules()
    const fresh = (await import('../workflow-trace-store')).useWorkflowTraceStore
    fresh.getState().hydrate()
    const trace = Object.values(fresh.getState().entries)[0]
    expect(trace.status).toBe('archived'); expect(trace.preview).toBe('候选预览')
    expect(trace.diagnostics).toBeUndefined()
  })
})

it('validates the local protocol and strips tagged reasoning from a visible preview', () => {
  expect(parseRelayProgress(relayProgressFixture({ preview: '<think>private</think>成品预览' }))?.preview).toBe('成品预览')
  expect(parseRelayProgress(relayProgressFixture({ preview: 'x'.repeat(32_769) }))).toBeNull()
  expect(parseRelayProgress(relayProgressFixture({ events: [{ sequence: 3, at: Date.now(), attempt: 1, phase: 'output' }] }))).toBeNull()
})
