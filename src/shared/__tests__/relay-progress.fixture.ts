import type { RelayProgressSnapshot } from '../relay-progress'

export function relayProgressFixture(overrides: Partial<RelayProgressSnapshot> = {}): RelayProgressSnapshot {
  const at = Date.now()
  return { version: 1, taskId: 'relay-task', workflowId: 'workflow-root', purpose: 'plot-outline:chapter:5:normal',
    attempt: 1, sequence: 2, at, startedAt: at - 4000, phase: 'output', lastModelEventAt: at,
    lastOutputAt: at, outputChars: 4, preview: '候选预览', previewTruncated: false,
    events: [{ sequence: 1, at: at - 4000, attempt: 1, phase: 'accepted' }, { sequence: 2, at, attempt: 1, phase: 'output' }], ...overrides }
}
