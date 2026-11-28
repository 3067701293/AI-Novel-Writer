import { REVIEW_REVISION_OPERATIONS } from '../../src/shared/review-revision-generation'

/** Review, revision, and recheck share a root but complete as separate desktop workflows. */
export function generationRelayWorkflowId(handle: { rootActionId: string; runId: string }, operation: unknown): string {
  return REVIEW_REVISION_OPERATIONS.some(candidate => candidate === operation) ? handle.runId : handle.rootActionId
}

/** Only the explicitly shaped local relay endpoint receives workflow metadata. */
export function localRelayOrigin(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl)
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      && /^\/[a-z0-9][a-z0-9-]{0,31}\/v1\/?$/u.test(url.pathname) && !url.username && !url.password
      ? url.origin : null
  } catch { return null }
}

const endpoints = new Map<string, Set<string>>()
export function relayWorkflowHeaders(baseUrl: string, workflowId?: string, purpose?: string): Record<string, string> {
  const origin = localRelayOrigin(baseUrl)
  if (!origin || !workflowId) return {}
  const origins = endpoints.get(workflowId) ?? new Set<string>()
  origins.add(origin); endpoints.set(workflowId, origins)
  return { 'x-shutong-workflow-id': workflowId,
    ...(purpose && /^[\w:.-]{1,160}$/u.test(purpose) ? { 'x-shutong-purpose': purpose } : {}) }
}

/** Called after the desktop workflow's save steps finish; idle queues never imply success. */
export async function finishRelayWorkflow(workflowId: string, status: 'completed' | 'failed' | 'cancelled'): Promise<{ delivered: boolean }> {
  if (!['completed', 'failed', 'cancelled'].includes(status)) throw new Error('RELAY_WORKFLOW_STATUS_INVALID')
  const origins = endpoints.get(workflowId)
  if (!origins?.size) return { delivered: false }
  const results = await Promise.allSettled([...origins].map(async origin => {
    const response = await fetch(`${origin}/api/workflows/${encodeURIComponent(workflowId)}/finish`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }), signal: AbortSignal.timeout(2000),
    })
    if (!response.ok) throw new Error(`RELAY_FINISH_HTTP_${response.status}`)
    origins.delete(origin)
  }))
  if (!origins.size) endpoints.delete(workflowId)
  return { delivered: results.every(r => r.status === 'fulfilled') }
}
