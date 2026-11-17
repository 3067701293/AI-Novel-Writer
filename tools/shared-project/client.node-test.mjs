import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ProjectClient } from './client.mjs'

const originalFetch = globalThis.fetch
const roots = []
afterEach(async () => {
  globalThis.fetch = originalFetch
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
async function connection(url = 'http://127.0.0.1:12345') {
  const root = await mkdtemp(path.join(tmpdir(), 'shared-client-test-')); roots.push(root)
  const file = path.join(root, 'connection.json')
  await writeFile(file, JSON.stringify({ version: 1, url, token: 'a'.repeat(64) }))
  return file
}
test('pins the novel path and sends the frozen session, overriding caller-supplied sessions', async () => {
  const calls = [], session = { projectId: 'A', leaseId: 'one', projectPath: '/novels/A' }
  globalThis.fetch = async (url, options) => {
    const input = JSON.parse(options.body); calls.push(input)
    assert.equal(url, 'http://127.0.0.1:12345/rpc')
    assert.equal(options.headers.Authorization, 'Bearer ' + 'a'.repeat(64))
    return Response.json({ result: input.method === 'describe' ? { session } : { saved: true } })
  }
  const client = new ProjectClient('/novels/A', await connection())
  await assert.rejects(() => client.call('commit'), /connect_project first/)
  await client.connect()
  await client.call('read', { target: { kind: 'config' }, session: { projectId: 'other' } })
  assert.equal(calls[0].params.projectPath, '/novels/A')
  assert.deepEqual(calls[1].params.session, session)
})
test('rejects non-local endpoint descriptors without making a request', async () => {
  globalThis.fetch = () => { throw new Error('must not fetch') }
  const client = new ProjectClient('/novels/A', await connection('https://example.org'))
  await assert.rejects(() => client.connect(), /SHARED_PROJECT_ENDPOINT_INVALID/)
})
test('MCP stdio initializes and advertises the actual project tools without an account or app request', async () => {
  const script = fileURLToPath(new URL('./mcp.mjs', import.meta.url))
  const child = spawn(process.execPath, [script, '--project', '/novels/A'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  child.stdin.end([
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  ].join('\n') + '\n')
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })
  assert.equal(code, 0, stderr)
  const messages = stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(messages[0].result.serverInfo.name, 'shutong-project')
  assert.deepEqual(messages[1].result.tools.map(tool => tool.name), [
    'connect_project', 'read_project_document', 'commit_project_changes', 'list_project_changes', 'get_project_change',
  ])
})
