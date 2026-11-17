#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function defaultConnectionFile() {
  const configHome = process.platform === 'darwin'
    ? path.join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32' ? process.env.APPDATA
      : process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config')
  if (!configHome) throw new Error('SHARED_PROJECT_CONNECTION_FILE_REQUIRED')
  return path.join(configHome, 'ai-novel-writer', 'shared-project-service.json')
}

export function parseOptions(argv) {
  const positional = []
  const options = {}
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--project' || argv[index] === '--connection-file') {
      const key = argv[index].slice(2)
      if (!argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error('Missing --' + key)
      options[key] = argv[++index]
    } else positional.push(argv[index])
  }
  return { options, positional }
}

/** This client is pinned to one novel; switching the GUI to another novel cannot redirect writes. */
export class ProjectClient {
  constructor(projectPath, connectionFile = defaultConnectionFile()) {
    if (!projectPath || !path.isAbsolute(projectPath)) throw new Error('Use --project with the absolute novel project path')
    this.projectPath = projectPath
    this.connectionFile = connectionFile
    this.session = null
  }

  async rpc(method, params) {
    let endpoint
    try { endpoint = JSON.parse(await readFile(this.connectionFile, 'utf8')) }
    catch { throw new Error('Open ShuTong and your novel first. Connection file is unavailable: ' + this.connectionFile) }
    const url = new URL(endpoint.url)
    if (endpoint.version !== 1 || url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
      || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || !/^[a-f0-9]{64}$/u.test(endpoint.token)) throw new Error('SHARED_PROJECT_ENDPOINT_INVALID')
    const response = await fetch(url.origin + '/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + endpoint.token },
      body: JSON.stringify({ method, params }), signal: AbortSignal.timeout(30_000),
    })
    const body = await response.json()
    if (!response.ok || body.error) throw new Error(body.error || 'SHARED_PROJECT_CONNECTION_FAILED')
    return body.result
  }

  async connect() {
    const project = await this.rpc('describe', { projectPath: this.projectPath })
    this.session = project.session
    return project
  }

  async call(method, params = {}) {
    if (!this.session) throw new Error('Call connect_project first; then read the documents before editing them.')
    return this.rpc(method, { ...params, session: this.session })
  }
}

async function main() {
  const { options, positional } = parseOptions(process.argv.slice(2))
  if (positional[0] === '--help') {
    process.stdout.write('Usage: node tools/shared-project/client.mjs --project /absolute/novel [--connection-file /path] describe|read|commit|history|change [JSON|-]\n')
    return
  }
  const client = new ProjectClient(options.project, options['connection-file'])
  const method = positional[0] || 'describe'
  const project = await client.connect()
  let result = project
  if (method !== 'describe') {
    let raw = positional[1] ?? '{}'
    if (raw === '-') {
      const chunks = []
      for await (const chunk of process.stdin) chunks.push(chunk)
      raw = Buffer.concat(chunks).toString('utf8')
    }
    const input = JSON.parse(raw)
    const params = method === 'read' ? { target: input } : method === 'commit' ? { request: input } : input
    result = await client.call(method, params)
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1 })
}
