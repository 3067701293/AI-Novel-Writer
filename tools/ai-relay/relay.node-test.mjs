import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { RelayState, lockRelay } from './task-store.mjs'
import { createRelay } from './server.mjs'
import { startProcess } from './process-runner.mjs'
import { installMcp } from './install.mjs'
import { runCodex } from './codex-app-server.mjs'
import { codexSettings } from './codex-settings.mjs'

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shutong-relay-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
const requestBody = text => ({ model: 'relay', messages: [{ role: 'user', content: text }] })
const sample = requestBody('写一章')
async function until(check, timeout = 5000) {
  const end = Date.now() + timeout
  while (!await check()) { assert.ok(Date.now() < end, 'condition timed out'); await delay(10) }
}
async function server(t, config = {}, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shutong-relay-http-')), configPath = path.join(root, 'config.json')
  await fs.writeFile(configPath, JSON.stringify({ channels: config }))
  const relay = await createRelay({ inbox: root, configPath, port: 0, log() {}, ...options })
  t.after(async () => { await relay.stop(); await fs.rm(root, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${relay.port}`
  const api = async (route, input) => {
    const response = await fetch(base + route, input === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
    return { status: response.status, data: await response.json() }
  }
  const complete = (text, extra = {}) => fetch(`${base}/codex/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-shutong-workflow-id': 'workflow-1' }, body: JSON.stringify({ ...requestBody(text), ...extra }) }).then(r => r.json())
  return { ...relay, root, base, api, complete }
}

test('claims are exclusive, renewable and fenced after lease expiry; cross-platform IDs cannot bypass scope', async t => {
  let now = 100
  const state = new RelayState(await directory(t), { now: () => now, leaseMs: 10 })
  const task = state.enqueue('codex', sample, 'workflow')
  const first = state.claim({ workerId: 'one', platform: 'codex' }), token = first.lease.token
  assert.equal(state.claim({ workerId: 'two', platform: 'codex' }), null)
  assert.throws(() => state.get(task.id, 'claude'), /TASK_NOT_FOUND/)
  now += 5; state.renew(task.id, token)
  now += 6; assert.equal(state.claim({ workerId: 'two' }), null)
  now += 5
  const takeover = state.claim({ workerId: 'two' }), next = takeover.lease.token
  assert.notEqual(next, token)
  assert.throws(() => state.complete(task.id, token, '旧结果'), /TASK_LEASE_STALE/)
  assert.equal(state.complete(task.id, next, '新结果').content, '新结果')
  assert.equal(state.complete(task.id, next, '新结果').content, '新结果')
  assert.throws(() => state.complete(task.id, next, '另一结果'), /TASK_RESULT_CONFLICT/)
})

test('invalid JSON never completes or loses the lease; valid JSON is accepted after correction', async t => {
  const state = new RelayState(await directory(t))
  const task = state.enqueue('codex', { ...sample, response_format: { type: 'json_object' } })
  const token = state.claim({ workerId: 'one' }).lease.token
  for (const text of ['', '{broken', '[]', 'null']) assert.throws(() => state.complete(task.id, token, text))
  assert.equal(task.state, 'leased')
  assert.equal(state.complete(task.id, token, '```json\n{"valid":true}\n```').content, '{"valid":true}')
  assert.throws(() => state.enqueue('codex', { ...sample, response_format: { type: 'json_schema', json_schema: {} } }), /UNSUPPORTED_RESPONSE_FORMAT/)
})

test('restart restores exact completed answers and requires an explicit app retry for interrupted work', async t => {
  const root = await directory(t), before = new RelayState(root)
  const first = before.enqueue('codex', sample, 'workflow'), token = before.claim({ workerId: 'one' }).lease.token
  before.complete(first.id, token, '保存的结果')
  const second = before.enqueue('codex', requestBody('正文'), 'workflow')
  before.claim({ id: second.id, workerId: 'one' })
  const after = new RelayState(root)
  assert.equal(after.enqueue('codex', sample, 'workflow').content, '保存的结果')
  assert.equal(after.get(second.id).state, 'interrupted')
  assert.equal(after.claim({ workerId: 'two' }), null)
  assert.equal(after.workflows.get('workflow').status, 'interrupted')
  assert.equal(after.enqueue('codex', requestBody('正文'), 'workflow').id, second.id)
  assert.equal(after.claim({ workerId: 'two' }).id, second.id)
  assert.equal(after.workflows.get('workflow').status, 'running')
})

test('queue idle is not workflow completion and unfinished tasks prevent a completion receipt', async t => {
  const state = new RelayState(await directory(t)), task = state.enqueue('codex', sample, 'workflow')
  assert.throws(() => state.finishWorkflow('workflow', 'completed'), /UNFINISHED/)
  state.complete(task.id, state.claim({ workerId: 'one' }).lease.token, '细纲')
  assert.equal(state.list().length, 0)
  assert.equal(state.workflows.get('workflow').status, 'running')
  state.finishWorkflow('workflow', 'completed')
  assert.equal(new RelayState(state.directory).workflows.get('workflow').status, 'completed')
})

test('a crash between stages admits the next app request without falsely completing or losing the prior answer', async t => {
  const root = await directory(t), before = new RelayState(root)
  const task = before.enqueue('codex', sample, 'workflow')
  before.complete(task.id, before.claim({ workerId: 'one' }).lease.token, '细纲')
  const after = new RelayState(root)
  assert.equal(after.workflows.get('workflow').status, 'interrupted')
  const next = after.enqueue('codex', requestBody('尚未请求的正文阶段'), 'workflow')
  assert.equal(next.state, 'pending')
  assert.equal(after.workflows.get('workflow').status, 'running')
  assert.equal(after.get(task.id).content, '细纲')
})

test('journal write failure rolls back memory; another instance cannot own the inbox', async t => {
  const root = await directory(t), unlock = lockRelay(root)
  assert.throws(() => lockRelay(root), /ALREADY_RUNNING/)
  unlock()
  const state = new RelayState(root), task = state.enqueue('codex', sample)
  const token = state.claim({ workerId: 'one' }).lease.token
  const rename = fsSync.renameSync
  fsSync.renameSync = () => { throw new Error('DISK_FAILURE') }
  try { assert.throws(() => state.complete(task.id, token, '不得伪报成功'), /DISK_FAILURE/) }
  finally { fsSync.renameSync = rename }
  assert.equal(state.get(task.id).state, 'leased')
  assert.equal(state.get(task.id).content, undefined)
})

test('HTTP claims cannot duplicate work, wrong tokens and invalid JSON are rejected before forwarding', async t => {
  const s = await server(t)
  const result = s.complete('JSON', { response_format: { type: 'json_object' } })
  await until(() => s.state.tasks.size === 1)
  const claims = await Promise.all(['one', 'two'].map(workerId => s.api('/api/next?platform=codex', { workerId })))
  assert.equal(claims.filter(c => c.data.task).length, 1)
  const task = claims.find(c => c.data.task).data.task
  assert.equal((await s.api(`/api/tasks/${task.id}/result`, { leaseToken: 'wrong', content: '{}' })).status, 409)
  assert.equal((await s.api(`/api/tasks/${task.id}/result`, { leaseToken: task.leaseToken, content: 'bad' })).status, 422)
  assert.equal((await s.api(`/api/tasks/${task.id}/result?platform=claude`, { leaseToken: task.leaseToken, content: '{}' })).status, 404)
  await s.api(`/api/tasks/${task.id}/result`, { leaseToken: task.leaseToken, content: '{"ok":true}' })
  assert.equal((await result).choices[0].message.content, '{"ok":true}')
  assert.equal(s.state.workflows.get('workflow-1').status, 'running')
  await s.api('/api/workflows/workflow-1/finish', { status: 'completed' })
  assert.equal((await s.api('/api/next?workflow_id=workflow-1', { workerId: 'one', wait: 1 })).data.workflow.status, 'completed')
})

test('deadline sends a failure to the app, even if another poll noticed expiry first', async t => {
  const s = await server(t, {}, { taskTimeoutMs: 40 })
  const result = s.complete('等待')
  await until(() => s.state.tasks.size === 1)
  await delay(50)
  await s.api('/api/next', { workerId: 'late' })
  assert.equal((await result).error.message, 'TASK_TIMEOUT')
  assert.equal(s.state.workflows.get('workflow-1').status, 'interrupted')
})

test('CLI auto mode forwards only successful validated output; shell syntax in prompts stays literal', async t => {
  const s = await server(t, { codex: { mode: 'cli', command: process.execPath, args: ['-e', 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>console.log(s.includes("$(touch")?"安全结果":"错误"))'] } })
  const result = await s.complete('$(touch /tmp/should-not-be-created) `echo nope`')
  assert.equal(result.choices[0].message.content, '安全结果')
  assert.equal([...s.state.tasks.values()][0].evidence.exitCode, 0)
})

test('CLI errors and malformed structured output return to manual without completing the app request', async t => {
  const s = await server(t, { codex: { mode: 'cli', command: process.execPath, args: ['-e', 'console.log("not json")'] } })
  const result = s.complete('JSON', { response_format: { type: 'json_object' } })
  await until(() => [...s.state.tasks.values()].some(t => t.error === 'INVALID_RESULT_JSON'))
  const task = (await s.api('/api/next', { workerId: 'human' })).data.task
  assert.equal(task.state, 'leased')
  await s.api(`/api/tasks/${task.id}/result`, { leaseToken: task.leaseToken, content: '{"fixed":true}' })
  assert.equal((await result).choices[0].message.content, '{"fixed":true}')
})

test('Codex model selection failures terminate the request before model dispatch', { skip: process.platform === 'win32' }, async t => {
  const root = await directory(t), command = path.join(root, 'mock-app-server.mjs')
  await fs.writeFile(command, `#!/usr/bin/env node
    import { createInterface } from 'node:readline';
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      if (!id) return;
      if (method === 'thread/start' || method === 'turn/start') process.exit(9);
      const result = method === 'account/read' ? { account: { type: 'chatgpt' } }
        : method === 'model/list' ? { data: [{ id: 'available', model: 'available', isDefault: true }] } : {};
      console.log(JSON.stringify({ id, result }));
    });`, { mode: 0o755 })
  const s = await server(t, { codex: { mode: 'app-server', command, model: 'missing' } }, { taskTimeoutMs: 15_000 })
  const result = await s.complete('审稿', { stream: false })
  assert.deepEqual(result.error, { type: 'relay_error', message: 'CODEX_MODEL_UNAVAILABLE' })
  const [task] = [...s.state.tasks.values()]
  assert.equal(task.state, 'failed')
  assert.deepEqual(task.progress.codexFrames, [])
  assert.equal(s.state.workflows.get(task.workflowId).status, 'interrupted')
})

test('a stopped HTTP server replays completed output and reclaims interrupted work only after app reconnects', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shutong-relay-restart-'))
  const configPath = path.join(root, 'config.json')
  await fs.writeFile(configPath, '{}')
  let relay = await createRelay({ inbox: root, configPath, port: 0, log() {} })
  const submit = async (text, content) => {
    const pending = fetch(`http://127.0.0.1:${relay.port}/codex/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-shutong-workflow-id': 'restart' }, body: JSON.stringify(requestBody(text)) }).then(r => r.json())
    await until(() => relay.state.list().some(t => t.state === 'pending'))
    if (content) {
      const task = relay.state.claim({ workerId: 'one' })
      const response = await fetch(`http://127.0.0.1:${relay.port}/api/tasks/${task.id}/result`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leaseToken: task.lease.token, content }) })
      assert.equal(response.status, 200)
    }
    return { pending }
  }
  try {
    const first = await submit('细纲', '完成的细纲')
    assert.equal((await first.pending).choices[0].message.content, '完成的细纲')
    const interrupted = await submit('正文')
    await relay.stop()
    assert.equal((await interrupted.pending).error.message, 'RELAY_STOPPED')
    relay = await createRelay({ inbox: root, configPath, port: 0, log() {} })
    assert.equal(relay.state.claim({ workerId: 'other' }), null)
    const cached = await fetch(`http://127.0.0.1:${relay.port}/codex/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-shutong-workflow-id': 'restart' }, body: JSON.stringify(requestBody('细纲')) }).then(r => r.json())
    assert.equal(cached.choices[0].message.content, '完成的细纲')
    const retried = await submit('正文', '恢复后的正文')
    assert.equal((await retried.pending).choices[0].message.content, '恢复后的正文')
    assert.equal(relay.state.tasks.size, 2)
  } finally { await relay.stop(); await fs.rm(root, { recursive: true, force: true }) }
})

test('hard timeout terminates a child that ignores SIGTERM instead of accepting partial stdout', { timeout: 6000 }, async () => {
  const proc = startProcess(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});console.log("partial");setInterval(()=>{},100)'], { timeoutMs: 200 })
  proc.child.stdin.end()
  await assert.rejects(proc.done, /TASK_TIMEOUT/)
  assert.throws(() => process.kill(proc.child.pid, 0), { code: 'ESRCH' })
})

test('CLI preserves split UTF-8 characters and nonzero exits never accept stdout', async () => {
  const proc = startProcess(process.execPath, ['-e', 'const b=Buffer.from("潮汐");process.stdout.write(b.subarray(0,2));setTimeout(()=>process.stdout.end(b.subarray(2)),20)'])
  proc.child.stdin.end()
  assert.equal((await proc.done).stdout, '潮汐')
  const failed = startProcess(process.execPath, ['-e', 'console.log("partial");process.exit(2)'])
  failed.child.stdin.end()
  await assert.rejects(failed.done, /CLI_EXIT_2/)
})

test('timeout also kills a detached command group after the parent exits on SIGTERM', { skip: process.platform === 'win32', timeout: 6000 }, async () => {
  const descendant = 'process.on("SIGTERM",()=>{});setInterval(()=>{},100)'
  const script = `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},100)`
  const proc = startProcess(process.execPath, ['-e', script], { timeoutMs: 500 })
  proc.child.stdin.end()
  let grandchild
  proc.child.stdout.on('data', b => { grandchild = Number(String(b).trim()) })
  try {
    await assert.rejects(proc.done, /TASK_TIMEOUT/)
    assert.ok(Number.isInteger(grandchild) && grandchild > 0)
    await until(() => { try { process.kill(grandchild, 0); return false } catch (e) { return e.code === 'ESRCH' } })
  } finally { if (grandchild) try { process.kill(grandchild, 'SIGKILL') } catch {} }
})

test('app-server requires a completed turn, rejects API-key accounts and does not accept premature final text', async t => {
  const root = await directory(t)
  const script = failure => `const rl=require('node:readline').createInterface({input:process.stdin});const send=x=>console.log(JSON.stringify(x));rl.on('line',line=>{const m=JSON.parse(line);if(!m.id)return;let result={};if(m.method==='account/read')result={account:{type:'${failure === 'account' ? 'apiKey' : 'chatgpt'}',planType:'plus'}};if(m.method==='model/list')result={data:[{id:'test',model:'test',isDefault:true}]};if(m.method==='thread/start')result={thread:{id:'thread'}};if(m.method==='turn/start'){result={turn:{id:'turn'}};send({id:m.id,result});send({method:'item/completed',params:{threadId:'thread',item:{id:'answer',type:'agentMessage',text:'partial'}}});${failure === 'eof' ? 'process.exit(0)' : `send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'${failure === 'failed' ? 'failed' : 'completed'}'}}})`};return}send({id:m.id,result})})`
  for (const failure of ['failed', 'eof', 'account', 'success']) {
    await fs.writeFile(path.join(root, 'app-server'), script(failure))
    const result = runCodex('test', { command: process.execPath, timeoutMinutes: 0.1 }, { cwd: root })
    if (failure === 'success') assert.equal((await result).content, 'partial')
    else await assert.rejects(result, failure === 'account' ? /CHATGPT_LOGIN_REQUIRED/ : failure === 'failed' ? /TURN_failed/ : /EOF_BEFORE_COMPLETION/)
  }
})

test('Codex settings use account capabilities and trace the requested, inherited and rerouted execution', { skip: process.platform === 'win32' }, async t => {
  const root = await directory(t), script = path.join(root, 'fake-codex.mjs'), configPath = path.join(root, 'config.json')
  const requests = path.join(root, 'requests.jsonl')
  await fs.writeFile(script, `#!/usr/bin/env node
    import fs from 'node:fs'; import { createInterface } from 'node:readline';
    const send = value => console.log(JSON.stringify(value));
    createInterface({ input: process.stdin }).on('line', line => {
      const message = JSON.parse(line);
      const { id, method, params } = message;
      if (!id) return;
      let result = {};
      if (method === 'account/read') result = { account: { type: 'chatgpt', planType: 'plus' } };
      if (method === 'model/list') result = params.cursor
        ? { data: [{ id: 'pro', model: 'pro-model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] }
        : { data: [{ id: 'base', model: 'base-model', isDefault: true, defaultReasoningEffort: 'low',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }], nextCursor: 'next' };
      if (method === 'thread/start' || method === 'turn/start') fs.appendFileSync(${JSON.stringify(requests)}, line + '\\n');
      if (method === 'thread/start') result = { thread: { id: 'thread', messages: ['PRIVATE_THREAD'] }, model: params.model, reasoningEffort: 'medium' };
      if (method === 'turn/start') {
        send({ id, result: { turn: { id: 'turn' } } });
        send({ method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn' } } });
        if (params.effort) send({ method: 'model/rerouted', params: { threadId: 'thread', turnId: 'turn', toModel: 'alternate' } });
        send({ method: 'item/completed', params: { threadId: 'thread', item: { id: 'answer', type: 'agentMessage', text: '正文' } } });
        send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
        return;
      }
      send({ id, result });
    });`, { mode: 0o755 })
  const command = { mode: 'app-server', command: script }
  await fs.writeFile(configPath, JSON.stringify({ channels: { codex: command, claude: { mode: 'manual' } } }))
  const settings = await codexSettings(configPath)
  assert.deepEqual(settings.models.map(model => model.model), ['base-model', 'pro-model'])
  assert.equal(settings.models[0].defaultEffort, 'low')
  await assert.rejects(codexSettings(configPath, { model: 'pro', effort: 'low' }), /CODEX_EFFORT_UNAVAILABLE/u)
  assert.equal((await codexSettings(configPath)).model, null)
  await codexSettings(configPath, { model: 'pro', effort: 'high' })
  await assert.rejects(fs.stat(requests), { code: 'ENOENT' })
  const saved = JSON.parse(await fs.readFile(configPath, 'utf8'))
  assert.deepEqual(saved.channels, { codex: { ...command, model: 'pro-model', effort: 'high' }, claude: { mode: 'manual' } })
  const events = []
  const explicit = await runCodex('PRIVATE_PROMPT', saved.channels.codex, { cwd: root, onEvent: event => events.push(event) })
  assert.deepEqual({ model: explicit.model, effort: explicit.effort, effortSource: explicit.effortSource,
    reroutedModel: explicit.reroutedModel }, { model: 'pro-model', effort: 'high', effortSource: 'explicit', reroutedModel: 'alternate' })
  assert.equal(events.find(event => event.phase === 'accepted').codex.effort, 'high')
  assert.ok(events.some(event => event.codex?.reroutedModel === 'alternate'))
  await codexSettings(configPath, { model: null, effort: null })
  const reset = JSON.parse(await fs.readFile(configPath, 'utf8'))
  assert.deepEqual(reset.channels.codex, command)
  const inheritedEvents = []
  const inherited = await runCodex('PRIVATE_PROMPT', reset.channels.codex, { cwd: root, onEvent: event => inheritedEvents.push(event) })
  assert.equal(inherited.model, 'base-model')
  assert.equal(inherited.effort, 'medium')
  assert.equal(inherited.effortSource, 'thread')
  const wire = (await fs.readFile(requests, 'utf8')).trim().split('\n').map(JSON.parse)
  const captured = [...events, ...inheritedEvents].flatMap(event => event.codexRpc ? [event.codexRpc] : [])
  assert.deepEqual(captured.filter(record => record.direction === 'out').map(record => record.frame), wire.map(({ id, method, params }) => ({
    id, method, params: method === 'thread/start' ? { model: params.model }
      : { threadId: params.threadId, ...(Object.hasOwn(params, 'effort') ? { effort: params.effort } : {}) },
  })))
  assert.equal(wire[1].params.effort, 'high')
  assert.equal(Object.hasOwn(wire[3].params, 'effort'), false)
  assert.deepEqual(captured.find(record => record.direction === 'in').frame.result,
    { model: 'pro-model', reasoningEffort: 'medium', thread: { id: 'thread' } })
  assert.doesNotMatch(JSON.stringify(captured), /PRIVATE_|baseInstructions|developerInstructions|"input"/u)
})

test('MCP stdio holds its lease and forwards a real HTTP completion', async t => {
  const s = await server(t)
  const child = spawn(process.execPath, ['tools/ai-relay/relay.mjs', 'mcp', '--platform', 'codex', '--port', String(s.port)], { stdio: ['pipe', 'pipe', 'pipe'] })
  t.after(() => child.kill())
  const lines = createInterface({ input: child.stdout }), waiting = new Map(); let id = 0
  t.after(() => lines.close())
  lines.on('line', line => { const msg = JSON.parse(line); waiting.get(msg.id)?.(msg.result) })
  const rpc = (method, params) => new Promise(resolve => { waiting.set(++id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params })+'\n') })
  assert.equal((await rpc('initialize', {})).serverInfo.name, 'shutong-relay')
  const tools = await rpc('tools/list', {})
  assert.ok(tools.tools.some(t => t.name === 'wait_for_task'))
  const result = s.complete('正文')
  await until(() => s.state.tasks.size === 1)
  const claimed = await rpc('tools/call', { name: 'get_next_task', arguments: {} })
  const task = JSON.parse(claimed.content[0].text).task
  const submitted = await rpc('tools/call', { name: 'submit_result', arguments: { task_id: task.id, content: 'MCP 正文' } })
  assert.ok(!submitted.isError)
  assert.equal((await result).choices[0].message.content, 'MCP 正文')
})

test('install merges and backs up Codex and Claude configs without changing other services', async t => {
  const root = await directory(t)
  const toml = path.join(root, 'config.toml'), original = '[mcp_servers.shutong-project]\ncommand="node"\nargs=["keep"]\n\n[settings]\nvalue=true\n'
  await fs.writeFile(toml, original)
  const first = await installMcp({ client: 'codex', configFile: toml, port: 8790 })
  assert.equal(await fs.readFile(first.backup, 'utf8'), original)
  assert.ok((await fs.readFile(toml, 'utf8')).includes(original.trim()))
  assert.equal((await installMcp({ client: 'codex', configFile: toml, port: 8790 })).changed, false)
  const json = path.join(root, 'claude.json')
  await fs.writeFile(json, JSON.stringify({ theme: 'dark', mcpServers: { existing: { command: 'keep' } } }))
  await installMcp({ client: 'claude', configFile: json })
  const merged = JSON.parse(await fs.readFile(json, 'utf8'))
  assert.equal(merged.theme, 'dark'); assert.equal(merged.mcpServers.existing.command, 'keep')
  await fs.writeFile(json, '{broken')
  await assert.rejects(installMcp({ client: 'claude', configFile: json }))
  assert.equal(await fs.readFile(json, 'utf8'), '{broken')
})
