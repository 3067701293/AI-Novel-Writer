import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { createSharedProjectRequestHandler } from '../shared-project-server'
import type { SharedProjectService } from '../shared-project-service'

const token = 'test-local-token'
async function rpc(body: unknown, headers: Record<string, string | undefined> = { authorization: 'Bearer ' + token }) {
  const service = { describe: vi.fn(() => ({ name: '测试小说' })), read: vi.fn(() => ({ revision: 'current' })) }
  const request = Object.assign(Readable.from([JSON.stringify(body)]), { method: 'POST', url: '/rpc', headers })
  let status = 0, result: unknown
  const response = { writeHead(value: number) { status = value }, end(value: string) { result = JSON.parse(value) } }
  await createSharedProjectRequestHandler(service as unknown as SharedProjectService, token)(
    request as IncomingMessage, response as unknown as ServerResponse,
  )
  return { status, result, service }
}
it('requires the local capability and rejects browser-origin requests before any project read', async () => {
  for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: 'Bearer ' + token, origin: 'https://example.org' }]) {
    const result = await rpc({ method: 'describe', params: { projectPath: '/novel' } }, headers)
    expect(result.status).toBe(403)
    expect(result.service.describe).not.toHaveBeenCalled()
  }
})
it('passes the frozen session into the service and returns structured data', async () => {
  const session = { projectId: 'novel', leaseId: 'lease', projectPath: '/novel' }
  const result = await rpc({ method: 'read', params: { session, target: { kind: 'config' } } })
  expect(result.status).toBe(200)
  expect(result.service.read).toHaveBeenCalledWith(session, { kind: 'config' })
  expect(result.result).toEqual({ result: { revision: 'current' } })
})
it('rejects missing sessions and unsupported methods', async () => {
  expect((await rpc({ method: 'read', params: {} })).result).toEqual({ error: 'PROJECT_SESSION_REQUIRED' })
  expect((await rpc({ method: 'sql', params: { session: {} } })).result).toEqual({ error: 'SHARED_PROJECT_METHOD_UNKNOWN' })
})
