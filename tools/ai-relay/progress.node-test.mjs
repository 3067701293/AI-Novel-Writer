import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createRelay } from './server.mjs'
import { createTaskProgress } from './progress.mjs'

async function until(check) {
  const deadline = Date.now() + 5000
  while (!await check()) { assert.ok(Date.now() < deadline, 'timed out waiting for progress'); await delay(10) }
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shutong-progress-'))
  const gate = path.join(root, 'finish'), count = path.join(root, 'starts'), command = path.join(root, 'fake-codex.mjs')
  await fs.writeFile(command, `#!/usr/bin/env node
import fs from 'node:fs';import{createInterface}from'node:readline';
const send=x=>console.log(JSON.stringify(x));const rl=createInterface({input:process.stdin});
rl.on('line',line=>{const m=JSON.parse(line);if(!m.id)return;let result={};
if(m.method==='account/read')result={account:{type:'chatgpt',planType:'plus'}};
if(m.method==='model/list')result={data:[{model:'test',id:'test',isDefault:true}]};
if(m.method==='thread/start')result={thread:{id:'thread'},model:'test',reasoningEffort:'medium'};
if(m.method==='turn/start'){fs.appendFileSync(${JSON.stringify(count)},'start\\n');send({id:m.id,result:{turn:{id:'turn'}}});
send({method:'item/started',params:{threadId:'thread',item:{id:'reasoning',type:'reasoning'}}});
send({method:'item/reasoning/summaryTextDelta',params:{threadId:'thread',itemId:'reasoning',delta:'PRIVATE_REASONING_MUST_NOT_LEAK'}});
send({method:'item/started',params:{threadId:'thread',item:{id:'answer',type:'agentMessage',phase:'final_answer'}}});
send({method:'item/agentMessage/delta',params:{threadId:'thread',itemId:'answer',delta:'{"draft":'}});
const timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(gate)}))return;clearInterval(timer);
send({method:'item/completed',params:{threadId:'thread',item:{id:'answer',type:'agentMessage',phase:'final_answer',text:'{"draft":"done"}'}}});
send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});},10);return;}send({id:m.id,result});});
`, { mode: 0o755 })
  const configPath = path.join(root, 'config.json')
  await fs.writeFile(configPath, JSON.stringify({ channels: { codex: { mode: 'app-server', command } } }))
  let relay = await createRelay({ inbox: root, configPath, port: 0, log() {} })
  t.after(async () => { await relay.stop(); await fs.rm(root, { recursive: true, force: true }) })
  const request = async signal => {
    const response = await fetch(`http://127.0.0.1:${relay.port}/codex/v1/chat/completions`, { method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'x-shutong-workflow-id': 'progress-test', 'x-shutong-purpose': 'plot-outline:chapter:3:normal' },
      body: JSON.stringify({ model: 'relay', stream: true, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: '写角色 JSON' }] }) })
    const events = [], chunks = []
    const done = (async () => {
      let buffer = ''
      for await (const bytes of response.body) {
        buffer += new TextDecoder().decode(bytes)
        const frames = buffer.split('\n\n'); buffer = frames.pop()
        for (const frame of frames) {
          const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n')
          if (!data || data === '[DONE]') continue
          const value = JSON.parse(data)
          if (value.shutong_progress) events.push(value.shutong_progress)
          if (value.choices?.[0]?.delta?.content) chunks.push(value.choices[0].delta.content)
        }
      }
    })()
    done.catch(() => {})
    return { events, chunks, done }
  }
  return { root, gate, count, request, get relay() { return relay }, restart: async () => {
    await relay.stop(); relay = await createRelay({ inbox: root, configPath, port: 0, log() {} })
  } }
}

test('app-server previews arrive before a validated final; reconnect replays a completed result without a new execution', async t => {
  const f = await fixture(t), pending = await f.request()
  await until(() => pending.events.some(event => event.preview === '{"draft":'))
  assert.deepEqual(pending.chunks, [])
  assert.equal([...f.relay.state.tasks.values()][0].state, 'auto')
  assert.ok(!JSON.stringify(pending.events).includes('PRIVATE_REASONING_MUST_NOT_LEAK'))
  await fs.writeFile(f.gate, 'finish'); await pending.done
  assert.equal(pending.chunks.join(''), '{"draft":"done"}')
  assert.equal(pending.events.at(-1).phase, 'returned')
  assert.deepEqual(pending.events.at(-1).codex, { model: 'test', effort: 'medium', effortSource: 'thread' })
  const debug = pending.events.at(-1).codexFrames
  assert.equal(debug.length, 4)
  assert.deepEqual(debug.find(frame => frame.direction === 'out' && frame.method === 'thread/start').frame.params, { model: 'test' })
  assert.deepEqual(debug.find(frame => frame.direction === 'out' && frame.method === 'turn/start').frame.params, { threadId: 'thread' })
  const [run] = await fetch(`http://127.0.0.1:${f.relay.port}/api/codex/runs`).then(response => response.json())
  assert.equal(run.workflowStatus, 'running')
  assert.deepEqual(run.codex, pending.events.at(-1).codex)
  const receipt = JSON.parse(await fs.readFile(path.join(f.root, '_done', `${run.id}.done.receipt.json`), 'utf8'))
  assert.equal(receipt.evidence.effort, 'medium')
  await f.restart()
  const replay = await f.request(); await replay.done
  assert.equal(replay.chunks.join(''), '{"draft":"done"}')
  assert.deepEqual(replay.events.at(-1).codexFrames, debug)
  assert.equal((await fs.readFile(f.count, 'utf8')).trim().split('\n').length, 1)
})

test('disconnect retains preview and fences the old worker; explicit reconnect gets a new attempt and ordered events', async t => {
  const f = await fixture(t), controller = new AbortController(), pending = await f.request(controller.signal)
  await until(() => pending.events.some(event => event.outputChars > 0))
  controller.abort(); await pending.done.catch(() => {})
  await until(() => [...f.relay.state.tasks.values()][0].state === 'cancelled')
  const old = [...f.relay.state.tasks.values()][0], sequence = old.progress.sequence
  assert.equal(old.progress.preview, '{"draft":')
  await f.restart()
  const retried = await f.request()
  await until(() => retried.events.some(event => event.attempt === 2 && event.outputChars > 0))
  assert.ok(retried.events.at(-1).sequence > sequence)
  await fs.writeFile(f.gate, 'finish'); await retried.done
  assert.equal(retried.chunks.join(''), '{"draft":"done"}')
  assert.equal(f.relay.state.tasks.size, 1)
})

test('connection heartbeats and quiet time never manufacture model activity or completion', () => {
  let at = 1000
  const task = { id: 'task', workflowId: 'flow', purpose: 'plot-outline:chapter:3:normal', attempts: 1, createdAt: at, platform: 'codex' }
  const updates = [], lines = []
  const trace = createTaskProgress({ save() {} }, task, value => updates.push(structuredClone(value)), line => lines.push(line), { now: () => at })
  trace.update('starting')
  trace.update(undefined, { codexRpc: { direction: 'out', method: 'thread/start', frame: { id: 4, method: 'thread/start', params: { model: 'test' } } } })
  assert.equal(task.progress.phase, 'starting')
  assert.equal(task.progress.lastModelEventAt, null)
  assert.deepEqual(task.progress.codexFrames[0].frame.params, { model: 'test' })
  trace.update('accepted', { modelEvent: true })
  const sequence = task.progress.sequence
  at += 120_000; trace.heartbeat()
  assert.equal(task.progress.sequence, sequence)
  assert.equal(task.progress.lastModelEventAt, 1000)
  assert.equal(task.progress.lastOutputAt, null)
  assert.equal(task.progress.phase, 'accepted')
  assert.match(lines.at(-1), /第 3 章大纲.*已用 2分00秒.*最近模型事件 120 秒前/u)
  const codex = { model: 'test', effort: 'high', effortSource: 'explicit' }
  trace.update('accepted', { codex })
  trace.update(undefined, { codex: { ...codex, reroutedModel: 'alternate' } })
  assert.equal(task.progress.phase, 'accepted')
  assert.equal(task.progress.events.at(-1).codex.reroutedModel, 'alternate')
  trace.update('output', { modelEvent: true, preview: '<think>PRIVATE_REASONING</think>正文' })
  assert.equal(task.progress.preview, '正文')
  assert.equal(task.progress.outputChars, 2)
})
