import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { StoreApi } from 'zustand'
import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import { useWorkflowStore, type WorkflowRun } from '../../../../stores/workflow-store'
import { useWorkflowTraceStore } from '../../../../stores/workflow-trace-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { relayProgressFixture } from '../../../../shared/__tests__/relay-progress.fixture'
import type { ProjectData } from '../../../../shared/ipc-channels'
import RunConsole from '../RunConsole'
import { RunCard } from '../RunCard'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const session = { projectId: 'trace-book', projectPath: '/books/trace', leaseId: 'lease' }
const stores = [useWorkflowStore, useWorkflowTraceStore, useProjectStore, useLocaleStore, useStageStore]
const initial = stores.map(store => store.getState())
let root: Root, host: HTMLDivElement, run: WorkflowRun, invoke: ReturnType<typeof vi.fn>, copy: ReturnType<typeof vi.fn>, cancel: ReturnType<typeof vi.fn<(runId?: string) => void>>

beforeEach(async () => {
  await page.viewport(1440, 1000)
  const now = Date.now(), relay = relayProgressFixture({ at: now, phase: 'generating', startedAt: now - 180_000, lastModelEventAt: now - 125_000,
    lastOutputAt: null, outputChars: 0, preview: '' })
  run = { id: 'run-one', projectPath: session.projectPath, projectSession: session, title: '生成故事架构', type: 'architecture_generation', status: 'running',
    currentStepIndex: 0, uiLocale: 'zh-CN', writingLanguage: 'zh-CN', createdAt: new Date(now - 180_000).toISOString(),
    steps: [{ id: 'outline', name: '情节大纲', description: '', status: 'running', startedAt: new Date(now - 180_000).toISOString(), logs: [],
      generationActivity: { operation: 'generate-plot-outline', diagnostics: { startedAt: now - 180_000, elapsedMs: 180_000,
        firstResponseMs: 10, lastResponseMs: 180_000, lastOutputMs: null, phase: 'stream', visibleEvents: 0, reasoningEvents: 0, relay } },
      workProgress: { from: 3, to: 7, completed: 2, current: 5, phase: 'generating' } }] }
  cancel = vi.fn<(runId?: string) => void>(); copy = vi.fn(async () => {}); invoke = vi.fn(async (channel: string) => {
    if (channel === 'dialog:select-export-directory') return { grantId: 'export', displayName: '导出目录' }
    if (channel === 'fs:grant-write-file') return { success: true }
    if (channel === 'character-proposal:list-pending-finalized' || channel === 'finalized-character:list-state-candidates') return []
    return null
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => {} } })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId, name: '记录', novelConfig: {} } as unknown as ProjectData })
  useWorkflowStore.setState({ activeRuns: [run], history: [], cancelWorkflow: cancel })
  useWorkflowTraceStore.setState({ entries: {}, persistenceError: false })
  useWorkflowTraceStore.getState().activity(run, '情节大纲', run.steps[0].generationActivity!.diagnostics)
  useStageStore.setState({ runConsole: { projectKey: session.projectPath, runId: run.id } })
  host = document.createElement('div'); host.className = 'paper-ink stage-shell'; host.style.cssText = 'display:flex;flex-direction:column;width:1300px;height:900px'
  document.body.append(host); root = createRoot(host)
  await act(async () => root.render(<><RunCard run={run} /><RunConsole /></>))
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); useWorkflowTraceStore.getState().flush()
  stores.forEach((store, index) => (store as StoreApi<unknown>).setState(initial[index], true))
  vi.restoreAllMocks()
})
const consoleRegion = () => page.getByRole('region', { name: '运行详情', exact: true })
const clickTab = (name: string) => userEvent.click(consoleRegion().getByRole('tab', { name, exact: true }))

describe('运行控制台', () => {
  it('shows actual chapter counts and quiet model time separately from fresh connection responses', async () => {
    expect(host.textContent).toContain('已校验 2 / 5 章')
    expect(host.textContent).toContain('正在生成第 5 章')
    expect(host.textContent).not.toContain('10%')
    expect(host.textContent).toContain('已有一段时间未收到模型新活动')
    expect(cancel).not.toHaveBeenCalled()
    const timings = [...host.querySelectorAll('.run-console .run-activity-times > div')].map(row => row.textContent)
    expect(timings.find(text => text?.startsWith('最近连接响应'))).toContain('0 秒前')
    expect(timings.find(text => text?.startsWith('最近模型活动'))).toContain('2 分')
    await userEvent.click(consoleRegion().getByRole('button', { name: '继续等待' }))
    expect(host.querySelector('.run-quiet')).toBeNull()
    expect(cancel).not.toHaveBeenCalled()
    expect(invoke.mock.calls.some(([channel]) => channel === 'generation:execute')).toBe(false)
  })

  it('previews candidate text without domain writes and retains it after closing and reopening the panel', async () => {
    const relay = relayProgressFixture({ preview: '第5章候选尚未校验', outputChars: 10 })
    await act(async () => useWorkflowTraceStore.getState().activity(run, '情节大纲', { ...run.steps[0].generationActivity!.diagnostics!, relay }))
    await clickTab('实时输出')
    expect(host.querySelector('.run-console-preview')?.textContent).toBe('第5章候选尚未校验')
    expect(host.querySelector('.run-console-body')?.textContent).toContain('待完整校验与保存')
    await userEvent.click(consoleRegion().getByRole('button', { name: '复制', exact: true }))
    expect(copy).toHaveBeenCalledWith('第5章候选尚未校验')
    await userEvent.click(consoleRegion().getByRole('button', { name: '收起运行详情' }))
    expect(host.querySelector('.run-console')).toBeNull()
    await userEvent.click(page.getByRole('button', { name: '展开运行详情' }))
    expect(host.querySelector('.run-console-preview')?.textContent).toBe('第5章候选尚未校验')
    expect(invoke.mock.calls.some(([channel]) => String(channel).startsWith('db:') || channel === 'fs:write-file')).toBe(false)
  })

  it('filters timestamped logs, exports through a directory grant and resizes with the keyboard', async () => {
    await clickTab('日志')
    const separator = consoleRegion().getByRole('separator', { name: '调整运行详情高度' })
    await userEvent.click(separator); await userEvent.keyboard('{ArrowUp}')
    expect(Number(host.querySelector('[role="separator"]')?.getAttribute('aria-valuenow'))).toBeGreaterThan(330)
    await userEvent.fill(consoleRegion().getByRole('textbox', { name: '筛选运行日志' }), '接受')
    expect(host.querySelectorAll('.run-timeline li')).toHaveLength(1)
    await userEvent.click(consoleRegion().getByRole('button', { name: '导出日志' }))
    expect(invoke).toHaveBeenCalledWith('dialog:select-export-directory')
    const exported = invoke.mock.calls.find(([channel]) => channel === 'fs:grant-write-file')!
    expect(exported[1]).toBe('export'); expect(exported[2]).toMatch(/\.txt$/u)
    expect(exported[3]).toContain('Codex 已接受请求')
    expect(exported[3]).toMatch(/\[\d{2}:\d{2}:\d{2}\]/u)
  })

  it('shows the actual outgoing fields in Request debug and copies the filtered JSON-RPC excerpts', async () => {
    const at = Date.now(), relay = relayProgressFixture({ sequence: 5, codexFrames: [
      { at, sequence: 3, attempt: 1, direction: 'out', method: 'thread/start',
        frame: { id: 4, method: 'thread/start', params: { model: 'test-model' } } },
      { at, sequence: 4, attempt: 1, direction: 'out', method: 'turn/start',
        frame: { id: 5, method: 'turn/start', params: { threadId: 'thread', effort: 'high' } } },
      { at, sequence: 5, attempt: 2, direction: 'out', method: 'turn/start',
        frame: { id: 5, method: 'turn/start', params: { threadId: 'thread-two' } } },
    ] })
    await act(async () => useWorkflowTraceStore.getState().activity(run, '情节大纲', { ...run.steps[0].generationActivity!.diagnostics!, relay }))
    await clickTab('请求调试')
    expect(host.querySelector('.run-console-debug')?.textContent).toContain('params.effort 缺省')
    expect(host.querySelector('.run-console-debug')?.textContent).toContain('"model": "test-model"')
    await userEvent.fill(consoleRegion().getByRole('textbox', { name: '筛选运行日志' }), 'high')
    expect(host.querySelectorAll('.run-console-debug li')).toHaveLength(1)
    await userEvent.click(consoleRegion().getByRole('button', { name: '复制', exact: true }))
    expect(copy).toHaveBeenCalledWith(expect.stringContaining('"effort": "high"'))
    expect(copy.mock.calls.at(-1)?.[0]).not.toContain('test-model')
  })

  it('only stops the current session and never exposes another project record', async () => {
    await userEvent.click(consoleRegion().getByRole('button', { name: '中止并保留已有结果' }))
    expect(cancel).toHaveBeenCalledExactlyOnceWith(run.id)
    await act(async () => useProjectStore.setState({ currentProject: { ...useProjectStore.getState().currentProject!, id: 'other', path: '/other' } }))
    expect(host.querySelector('.run-console')).toBeNull()
  })

  it('shows a requested stop distinctly from failure and clears stale generating labels', async () => {
    const stopped: WorkflowRun = { ...run, status: 'failed', stopReason: 'cancelled', completedAt: new Date().toISOString(),
      error: '工作流已取消', steps: [{ ...run.steps[0], status: 'failed', error: 'GENERATION_WORKFLOW_CANCELLED' }] }
    await act(async () => {
      useWorkflowStore.setState({ activeRuns: [], history: [stopped] })
      useWorkflowTraceStore.getState().record(stopped, { at: Date.now(), kind: 'status', message: 'cancelled' })
      root.render(<><RunCard run={stopped} /><RunConsole /></>)
    })
    expect(host.querySelector('.run-card-meta')?.textContent).toContain('已中止')
    expect(host.querySelector('.run-step-meta')?.textContent).toBe('已中止')
    expect(host.querySelector('.pi-notice-title')?.textContent).toBe('本次运行已中止')
    expect(host.querySelector('.run-activity-progress')?.textContent).toBe('已校验 2 / 5 章')
    expect(host.textContent).not.toContain('正在生成第')
    expect(consoleRegion().getByRole('button', { name: '中止并保留已有结果' })).not.toBeInTheDocument()
    expect(host.querySelector('.run-timeline')?.textContent).toContain('已按请求中止')
  })
})
