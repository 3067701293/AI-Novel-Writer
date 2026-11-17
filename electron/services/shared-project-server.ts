import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ProjectSessionContext } from '../../src/shared/ipc-channels'
import type { SharedProjectCommit, SharedProjectTarget } from '../../src/shared/shared-project'
import type { SharedProjectService } from './shared-project-service'

export interface SharedProjectEndpoint { version: 1; url: string; token: string }
const MAX_BODY_BYTES = 8 * 1024 * 1024

/** Kept separate from Electron and the listener so the actual RPC boundary is testable. */
export function createSharedProjectRequestHandler(service: SharedProjectService, token: string): http.RequestListener {
  return async (request, response) => {
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      response.end(JSON.stringify(value))
    }
    const actual = Buffer.from(request.headers.authorization ?? '')
    const expected = Buffer.from('Bearer ' + token)
    if (request.headers.origin || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      reply(403, { error: 'SHARED_PROJECT_AUTH_REQUIRED' }); return
    }
    if (request.method !== 'POST' || request.url !== '/rpc') {
      reply(404, { error: 'NOT_FOUND' }); return
    }
    try {
      let size = 0
      const chunks: Buffer[] = []
      for await (const raw of request) {
        const chunk = Buffer.from(raw)
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          reply(413, { error: 'SHARED_PROJECT_REQUEST_TOO_LARGE' }); return
        }
        chunks.push(chunk)
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        method: string
        params?: {
          projectPath?: string; session?: ProjectSessionContext; target?: SharedProjectTarget
          request?: SharedProjectCommit; before?: number; limit?: number; operationId?: string
        }
      }
      const params = input.params ?? {}
      let result: unknown
      if (input.method === 'describe') {
        if (typeof params.projectPath !== 'string') throw new Error('SHARED_PROJECT_PATH_REQUIRED')
        result = service.describe(params.projectPath)
      } else {
        if (!params.session) throw new Error('PROJECT_SESSION_REQUIRED')
        switch (input.method) {
          case 'read': result = service.read(params.session, params.target!); break
          case 'commit': result = service.commit(params.session, params.request!); break
          case 'history': result = service.history(params.session, { before: params.before, limit: params.limit }); break
          case 'change':
            if (typeof params.operationId !== 'string') throw new Error('SHARED_PROJECT_CHANGE_REQUIRED')
            result = service.change(params.session, params.operationId); break
          default: throw new Error('SHARED_PROJECT_METHOD_UNKNOWN')
        }
      }
      reply(200, { result })
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      // Fixed domain codes only; unexpected exceptions must not expose paths or DB details.
      reply(400, { error: /^[A-Z][A-Z0-9_]+(?::[a-zA-Z0-9:_-]+)?$/u.test(message)
        ? message : 'SHARED_PROJECT_REQUEST_FAILED' })
    }
  }
}

export async function startSharedProjectServer(service: SharedProjectService, descriptorPath: string): Promise<() => Promise<void>> {
  const token = randomBytes(32).toString('hex')
  const server = http.createServer(createSharedProjectRequestHandler(service, token))
  server.requestTimeout = 30_000
  server.headersTimeout = 10_000
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('SHARED_PROJECT_LISTEN_FAILED')
  const endpoint: SharedProjectEndpoint = { version: 1, url: 'http://127.0.0.1:' + address.port, token }
  const temporary = descriptorPath + '.' + token.slice(0, 12) + '.tmp'
  try {
    await fs.mkdir(path.dirname(descriptorPath), { recursive: true })
    await fs.writeFile(temporary, JSON.stringify(endpoint), { mode: 0o600, flag: 'wx' })
    await fs.rename(temporary, descriptorPath)
    await fs.chmod(descriptorPath, 0o600)
  } catch (error) {
    server.closeAllConnections()
    server.close()
    await fs.rm(temporary, { force: true })
    throw error
  }
  return async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    try {
      const current = JSON.parse(await fs.readFile(descriptorPath, 'utf8')) as SharedProjectEndpoint
      if (current.token === token) await fs.rm(descriptorPath, { force: true })
    } catch { /* Another launch or an already removed descriptor needs no cleanup. */ }
  }
}
