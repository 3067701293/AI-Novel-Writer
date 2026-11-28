import { create } from 'zustand'
import type { GenerationTransportDiagnostics } from '../shared/generation-contract'
import { RELAY_PHASES, parseCodexExecution, parseCodexRpcRecord, type CodexExecution, type CodexRpcRecord, type RelayPhase } from '../shared/relay-progress'
import { randomUUID } from '../utils/id'
import type { ChapterWorkProgress } from '../shared/workflow-progress'
import type { WorkflowRun, WorkflowStatus } from './workflow-store'

export interface WorkflowTraceEvent {
  id: string
  at: number
  kind: 'log' | 'step' | 'status' | 'relay'
  message?: string
  phase?: RelayPhase
  purpose?: string
  attempt?: number
  codex?: CodexExecution
}
export type WorkflowCodexRpc = CodexRpcRecord & { taskId: string; purpose: string }

export interface WorkflowTrace {
  runId: string
  projectId: string
  projectPath: string
  title: string
  createdAt: number
  updatedAt: number
  status: WorkflowStatus | 'archived'
  stepName: string
  events: WorkflowTraceEvent[]
  relaySequences: Record<string, number>
  codexFrames?: WorkflowCodexRpc[]
  diagnostics?: GenerationTransportDiagnostics
  workProgress?: ChapterWorkProgress
  preview: string
  previewPending: boolean
  previewTruncated: boolean
  quietAcknowledgedAt?: number
}
const STORAGE_KEY = 'shutong-workflow-traces-v1'
const LIMIT = 12
const CODEX_FRAME_LIMIT = 96
let hydrated = false
let saveTimer: ReturnType<typeof setTimeout> | undefined
const traceKey = (projectId: string, runId: string) => `${projectId}:${runId}`
const cap = (entries: Record<string, WorkflowTrace>) => Object.fromEntries(Object.entries(entries)
  .sort(([, a], [, b]) => b.updatedAt - a.updatedAt).slice(0, LIMIT))
const put = (entries: Record<string, WorkflowTrace>, key: string, trace: WorkflowTrace) => cap({
  [key]: trace, ...Object.fromEntries(Object.entries(entries).filter(([id]) => id !== key)),
})
function save() {
  clearTimeout(saveTimer); saveTimer = undefined
  try {
    if (typeof localStorage === 'undefined') return
    // Leave room for the author's unsaved editor drafts in the same origin's storage.
    const entries = Object.values(useWorkflowTraceStore.getState().entries)
      .sort((a, b) => b.updatedAt - a.updatedAt).map(trace => ({ ...trace, diagnostics: undefined }))
    let serialized = JSON.stringify({ version: 1, entries: Object.fromEntries(entries.map(trace => [traceKey(trace.projectId, trace.runId), trace])) })
    while (serialized.length > 250_000 && entries.length > 1) {
      entries.pop()
      serialized = JSON.stringify({ version: 1, entries: Object.fromEntries(entries.map(trace => [traceKey(trace.projectId, trace.runId), trace])) })
    }
    localStorage.setItem(STORAGE_KEY, serialized)
    useWorkflowTraceStore.setState({ persistenceError: false })
  } catch {
    // An optional log cache must not keep storage full at the expense of writing drafts.
    try { localStorage.removeItem(STORAGE_KEY) } catch { /* The memory journal remains available. */ }
    useWorkflowTraceStore.setState({ persistenceError: true })
  }
}
const scheduleSave = () => { if (!saveTimer) saveTimer = setTimeout(save, 1000) }
function initial(run: WorkflowRun): WorkflowTrace {
  return { runId: run.id, projectId: run.projectSession?.projectId ?? '', projectPath: run.projectPath, title: run.title,
    createdAt: Date.parse(run.createdAt) || Date.now(), updatedAt: Date.now(), status: run.status, stepName: '',
    events: [], relaySequences: {}, preview: '', previewPending: false, previewTruncated: false }
}
function append(trace: WorkflowTrace, event: Omit<WorkflowTraceEvent, 'id'>): void {
  trace.events = [...trace.events, { ...event, id: randomUUID() }].slice(-240)
}

function restoreCodexFrames(value: unknown): WorkflowCodexRpc[] | undefined {
  if (!Array.isArray(value)) return
  return value.slice(-CODEX_FRAME_LIMIT).flatMap(raw => {
    const record = parseCodexRpcRecord(raw)
    if (!record || typeof raw.taskId !== 'string' || !/^[\w-]{1,100}$/u.test(raw.taskId)
      || typeof raw.purpose !== 'string' || !/^[\w:.-]{0,160}$/u.test(raw.purpose)) return []
    return [{ ...record, taskId: raw.taskId, purpose: raw.purpose }]
  })
}

/** A bounded local display journal. It never restores an active task or writes novel facts. */
export const useWorkflowTraceStore = create<{
  entries: Record<string, WorkflowTrace>
  persistenceError: boolean
  hydrate: () => void
  record: (run: WorkflowRun, event?: Omit<WorkflowTraceEvent, 'id'>) => void
  activity: (run: WorkflowRun, stepName: string, diagnostics?: GenerationTransportDiagnostics) => void
  progress: (run: WorkflowRun, progress: ChapterWorkProgress) => void
  preview: (run: WorkflowRun, text: string, pending: boolean) => void
  acknowledgeQuiet: (run: WorkflowRun, message: string) => void
  flush: () => void
}>(set => ({
  entries: {}, persistenceError: false,
  hydrate: () => {
    if (hydrated) return
    hydrated = true
    try {
      if (typeof localStorage === 'undefined') return
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw || raw.length > 3_000_000) return
      const parsed = JSON.parse(raw)
      if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') return
      const entries: Record<string, WorkflowTrace> = {}
      for (const value of Object.values(parsed.entries).slice(0, LIMIT)) {
        const trace = value as WorkflowTrace
        if (!trace || typeof trace.projectId !== 'string' || typeof trace.runId !== 'string' || typeof trace.projectPath !== 'string'
          || typeof trace.title !== 'string' || !Number.isFinite(trace.createdAt) || !Number.isFinite(trace.updatedAt)
          || !Array.isArray(trace.events) || !trace.relaySequences || typeof trace.relaySequences !== 'object') continue
        entries[traceKey(trace.projectId, trace.runId)] = { ...trace, status: 'archived', diagnostics: undefined,
          codexFrames: restoreCodexFrames(trace.codexFrames),
          preview: typeof trace.preview === 'string' ? trace.preview.slice(0, 32_768) : '',
          previewTruncated: Boolean(trace.previewTruncated),
          events: trace.events.filter(event => event && typeof event.id === 'string' && Number.isFinite(event.at)
            && Math.abs(event.at) <= 8.64e15 && ['log', 'step', 'status', 'relay'].includes(event.kind)
            && (event.message === undefined || typeof event.message === 'string')
            && (event.purpose === undefined || typeof event.purpose === 'string')
            && (event.phase === undefined || RELAY_PHASES.includes(event.phase)))
            .map(event => ({ ...event, message: event.message?.slice(0, 600), purpose: event.purpose?.slice(0, 160),
              codex: parseCodexExecution(event.codex) })).slice(-240) }
      }
      set(state => ({ entries: cap({ ...entries, ...state.entries }) }))
    } catch { set({ persistenceError: true }) }
  },
  record: (run, event) => {
    if (!run.projectSession) return
    useWorkflowTraceStore.getState().hydrate()
    set(state => {
      const key = traceKey(run.projectSession!.projectId, run.id)
      const trace = { ...(state.entries[key] ?? initial(run)), status: run.status, updatedAt: Date.now() }
      if (event) append(trace, { ...event, message: event.message?.slice(0, 600) })
      return { entries: put(state.entries, key, trace) }
    })
    scheduleSave()
  },
  activity: (run, stepName, diagnostics) => {
    if (!run.projectSession) return
    useWorkflowTraceStore.getState().hydrate()
    set(state => {
      const key = traceKey(run.projectSession!.projectId, run.id)
      const previous = state.entries[key] ?? initial(run)
      const trace: WorkflowTrace = { ...previous, status: run.status, stepName, updatedAt: Date.now(), diagnostics,
        relaySequences: { ...previous.relaySequences } }
      const relay = diagnostics?.relay
      if (relay) {
        const seen = trace.relaySequences[relay.taskId] ?? 0
        for (const event of relay.events) if (event.sequence > seen) append(trace, {
          at: event.at, kind: 'relay', phase: event.phase, purpose: relay.purpose, attempt: event.attempt, codex: event.codex,
        })
        const frames = relay.codexFrames?.filter(frame => frame.sequence > seen)
        if (frames?.length) trace.codexFrames = [...(trace.codexFrames ?? []),
          ...frames.map(frame => ({ ...frame, taskId: relay.taskId, purpose: relay.purpose }))].slice(-CODEX_FRAME_LIMIT)
        trace.relaySequences[relay.taskId] = Math.max(seen, relay.sequence)
        trace.preview = relay.preview; trace.previewPending = true; trace.previewTruncated = relay.previewTruncated
      } else if (!diagnostics || diagnostics.startedAt !== previous.diagnostics?.startedAt) {
        trace.preview = ''; trace.previewPending = false; trace.previewTruncated = false
      }
      return { entries: put(state.entries, key, trace) }
    })
    scheduleSave()
  },
  progress: (run, progress) => {
    useWorkflowTraceStore.getState().record(run)
    const key = traceKey(run.projectSession?.projectId ?? '', run.id)
    set(state => ({ entries: state.entries[key] ? { ...state.entries, [key]: { ...state.entries[key], workProgress: progress } } : state.entries }))
  },
  preview: (run, text, pending) => {
    if (!run.projectSession) return
    const key = traceKey(run.projectSession.projectId, run.id)
    set(state => ({ entries: state.entries[key] ? { ...state.entries, [key]: { ...state.entries[key], preview: text.slice(0, 32_768), previewPending: pending, previewTruncated: text.length > 32_768 } } : state.entries }))
    scheduleSave()
  },
  acknowledgeQuiet: (run, message) => {
    useWorkflowTraceStore.getState().record(run, { at: Date.now(), kind: 'step', message })
    const key = traceKey(run.projectSession?.projectId ?? '', run.id)
    set(state => ({ entries: state.entries[key] ? { ...state.entries, [key]: { ...state.entries[key], quietAcknowledgedAt: Date.now() } } : state.entries }))
  },
  flush: save,
}))
