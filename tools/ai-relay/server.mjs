import http from 'node:http'
import { Buffer } from 'node:buffer'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { RelayState, lockRelay, platformPattern } from './task-store.mjs'
import { startProcess } from './process-runner.mjs'
import { runCodex } from './codex-app-server.mjs'
import { PANEL_HTML } from './panel.mjs'
import { createTaskProgress, purposeLabel } from './progress.mjs'
import { codexSettings } from './codex-settings.mjs'

const CODEX_PREFLIGHT_FAILURES = new Set(['CODEX_MODEL_UNAVAILABLE', 'CODEX_EFFORT_UNAVAILABLE', 'CHATGPT_LOGIN_REQUIRED'])

const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)) }
async function body(req) {
  const chunks = []; let size = 0
  for await (const chunk of req) { size += chunk.length; if (size > 4 * 1024 * 1024) throw new Error('REQUEST_TOO_LARGE'); chunks.push(chunk) }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('INVALID_JSON_BODY') }
}
export function renderPrompt(task) {
  return [`<!-- 书童转发任务 ${task.id} · 通道 ${task.platform} -->`, '# 书童写作任务',
    '以下为书童的一次生成请求。只输出要求的正文或 JSON，不加前言，不调用工具或修改文件。',
    ...(task.json ? ['必须只输出合法的 JSON 对象。'] : []), ...task.messages.flatMap(m => [
      `## ${m.role}`, typeof m.content === 'string' ? m.content : m.content.map(p => p?.text ?? '').join(''),
    ])].join('\n\n')
}

export async function createRelay({ inbox, configPath, port = 8787, host = '127.0.0.1', leaseMs, taskTimeoutMs, log = console.error } = {}) {
  const unlock = lockRelay(inbox)
  let state
  try { state = new RelayState(inbox, { leaseMs, taskTimeoutMs }) } catch (e) { unlock(); throw e }
  const live = new Map(), running = new Map(), queues = new Map(), jobs = new Set()
  const progressListeners = new Map(), traces = new Map()
  const traceFor = task => {
    let trace = traces.get(task.id)
    if (!trace || trace.attempt !== task.attempts) {
      trace = { ...createTaskProgress(state, task, progress => {
        for (const listener of progressListeners.get(task.id) ?? []) listener(progress)
      }, log), attempt: task.attempts }
      traces.set(task.id, trace)
    }
    return trace
  }
  let stopping = false
  const configFor = async platform => {
    try {
      const data = JSON.parse(await fs.readFile(configPath, 'utf8'))
      const config = data.channels?.[platform]
      if (!config || config.mode === 'manual') return null
      if (!['cli', 'app-server'].includes(config.mode) || typeof config.command !== 'string' || !config.command
        || config.args && (!Array.isArray(config.args) || !config.args.every(a => typeof a === 'string'))
        || config.timeoutMinutes !== undefined && (!Number.isFinite(config.timeoutMinutes) || config.timeoutMinutes <= 0)) throw new Error('INVALID_CHANNEL_CONFIG')
      return config
    } catch (e) { if (e.code !== 'ENOENT') log(`配置错误，保留人工处理：${e.message}`); return null }
  }
  async function archive(task) {
    const dir = path.join(inbox, '_done'); await fs.mkdir(dir, { recursive: true })
    const status = task.state === 'completed' ? 'done' : task.state
    await fs.writeFile(path.join(dir, `${task.id}.${status}.prompt.md`), renderPrompt(task))
    if (task.content !== undefined) await fs.writeFile(path.join(dir, `${task.id}.${status}.answer.md`), task.content)
    await fs.writeFile(path.join(dir, `${task.id}.${status}.receipt.json`), JSON.stringify({ ...state.summary(task), evidence: task.evidence, completedAt: task.completedAt }))
  }
  function deliver(task) {
    for (const listener of live.get(task.id) ?? []) listener(task)
    live.delete(task.id)
  }
  async function submit(id, token, content, platform, evidence) {
    if (state.get(id).state === 'completed') return state.summary(state.complete(id, token, content, platform))
    state.authorized(id, token, platform)
    traceFor(state.get(id)).update('validating')
    const task = state.complete(id, token, content, platform, evidence)
    traceFor(task).update('returned', { preview: task.content })
    await archive(task).catch(e => log(`历史副本写入失败，结果已保存到状态文件：${e.message}`))
    deliver(task)
    traces.delete(task.id)
    return state.summary(task)
  }
  function auto(task, config) {
    if (task.state !== 'pending') return
    const claimed = state.claim({ id: task.id, workerId: 'cli', automatic: true })
    const token = claimed.lease.token, controller = new AbortController()
    const trace = traceFor(task)
    trace.update('queued')
    running.set(task.id, controller)
    const heartbeat = setInterval(() => { try { state.renew(task.id, token) } catch { controller.abort() } }, Math.max(10, Math.floor(state.leaseMs / 3)))
    const activityTimer = setInterval(() => { if (!controller.signal.aborted && !stopping) trace.heartbeat() }, 15_000)
    const job = (queues.get(task.platform) ?? Promise.resolve()).then(async () => {
      if (stopping) return
      state.authorized(task.id, token)
      const work = path.join(inbox, '_work', task.id, randomUUID()); await fs.mkdir(work, { recursive: true })
      trace.update('starting')
      try {
        let content, evidence
        if (config.mode === 'app-server') {
          const result = await runCodex(renderPrompt(task), config, { cwd: work, signal: controller.signal, onEvent: event => {
            if (controller.signal.aborted || stopping) return
            // A later reasoning item must not hide the already received candidate.
            const phase = event.phase === 'generating' && task.progress?.phase === 'output' ? 'output' : event.phase
            trace.update(phase, event)
          } })
          const { content: text, ...metadata } = result; content = text; evidence = metadata
        } else {
          const outputFile = path.join(work, 'output.md'), raw = config.args ?? []
          const args = raw.map(arg => arg.replaceAll('{prompt}', renderPrompt(task)).replaceAll('{output}', outputFile))
          const proc = startProcess(config.command, args, { cwd: work, signal: controller.signal, timeoutMs: (config.timeoutMinutes ?? 20) * 60_000 })
          trace.update('claimed')
          proc.child.stdin.end(raw.some(a => a.includes('{prompt}')) ? '' : renderPrompt(task))
          const result = await proc.done
          content = await fs.readFile(outputFile, 'utf8').catch(e => { if (e.code === 'ENOENT') return result.stdout; throw e })
          content = content.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'gu'), '')
          evidence = { transport: 'cli', command: config.command, exitCode: 0 }
        }
        await submit(task.id, token, content, undefined, evidence)
      } catch (e) {
        trace.update(stopping ? 'interrupted' : controller.signal.aborted ? 'cancelled' : 'failed')
        const current = state.get(task.id)
        if (current.lease?.token === token) {
          const code = e.message.split(':', 1)[0]
          if (config.mode === 'app-server' && CODEX_PREFLIGHT_FAILURES.has(code)) {
            state.cancel(task.id, code)
            deliver(current)
            await archive(current).catch(error => log(error.message))
            log(`! ${task.id} · ${code}`)
            return
          }
          state.release(task.id, token, undefined, e.message)
          const dir = path.join(inbox, task.platform); await fs.mkdir(dir, { recursive: true })
          await fs.writeFile(path.join(dir, `${task.id}.cli-error.txt`), e.message)
          log(`! ${task.id} 已转人工：${e.message}`)
        }
      } finally { await fs.rm(work, { recursive: true, force: true }) }
    }).catch(e => log(`! ${task.id} ${e.message}`)).finally(() => { clearInterval(heartbeat); clearInterval(activityTimer); running.delete(task.id); traces.delete(task.id); jobs.delete(job) })
    jobs.add(job); queues.set(task.platform, job)
  }
  function attach(req, res, task, stream) {
    // A shutdown can happen while the prompt file is being written, before this response is registered.
    if (stopping) { traceFor(task).update('interrupted'); state.cancel(task.id, 'RELAY_STOPPED') }
    const created = Math.floor(task.createdAt / 1000), base = { id: `chatcmpl-${task.id}`, created, model: task.model }
    res.writeHead(200, stream ? { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' } : { 'Content-Type': 'application/json; charset=utf-8' })
    const progress = value => {
      if (stream && !res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify({ shutong_progress: value })}\n\n`)
    }
    if (task.progress) progress(task.progress)
    const finish = result => {
      if (res.writableEnded || res.destroyed) return
      clearInterval(keepalive)
      if (result.state !== 'completed') {
        const error = { error: { message: result.error ?? 'TASK_CANCELLED', type: 'relay_error' } }
        return res.end(stream ? `data: ${JSON.stringify(error)}\n\ndata: [DONE]\n\n` : JSON.stringify(error))
      }
      if (stream) {
        res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: result.content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
        res.end('data: [DONE]\n\n')
      } else res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: result.content }, finish_reason: 'stop' }] }))
    }
    const keepalive = setInterval(() => res.write(stream ? ': waiting\n\n' : ' '), 15_000)
    if (['completed', 'failed', 'cancelled'].includes(task.state)) { finish(task); return }
    res.write(stream ? ': queued\n\n' : ' ')
    const listeners = live.get(task.id) ?? new Set(); listeners.add(finish); live.set(task.id, listeners)
    const observers = progressListeners.get(task.id) ?? new Set(); observers.add(progress); progressListeners.set(task.id, observers)
    res.on('close', () => {
      clearInterval(keepalive); listeners.delete(finish)
      observers.delete(progress); if (!observers.size) progressListeners.delete(task.id)
      if (live.get(task.id) === listeners && listeners.size === 0) {
        live.delete(task.id); running.get(task.id)?.abort(); state.cancel(task.id)
        archive(state.get(task.id)).catch(e => log(e.message))
      }
    })
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${host}:${port}`)
    try {
      if (stopping) return json(res, 503, { error: 'RELAY_STOPPING' })
      const relayPort = server.address().port
      const trustedHosts = [host, ...(host === '127.0.0.1' ? ['localhost'] : [])].map(name => new URL(`http://${name}:${relayPort}`).host)
      const trustedHost = trustedHosts.includes(req.headers.host)
      if (req.headers.origin && (!trustedHost || req.headers.origin !== `http://${req.headers.host}`)) return json(res, 403, { error: 'ORIGIN_REFUSED' })
      const platform = url.searchParams.get('platform') || undefined, workflowId = url.searchParams.get('workflow_id') || undefined
      const taskRoute = /^\/api\/tasks\/([\w-]+)(?:\/(claim|result|renew|release))?$/u.exec(url.pathname)
      const workflowRoute = /^\/api\/workflows\/([\w:.-]+)(?:\/(finish))?$/u.exec(url.pathname)
      if (req.method === 'GET' && url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(PANEL_HTML) }
      if (url.pathname === '/api/codex/settings') {
        if (!trustedHost) return json(res, 403, { error: 'ORIGIN_REFUSED' })
        if (req.method === 'GET') return json(res, 200, await codexSettings(configPath))
        if (req.method === 'PUT') {
          if (!req.headers.origin || !req.headers['content-type']?.startsWith('application/json')) return json(res, 403, { error: 'ORIGIN_REFUSED' })
          const selection = await body(req)
          const settings = await codexSettings(configPath, selection)
          return settings.mode === 'app-server' ? json(res, 200, settings) : json(res, 409, { error: 'CODEX_NOT_AUTOMATIC' })
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/codex/runs') {
        if (!trustedHost) return json(res, 403, { error: 'ORIGIN_REFUSED' })
        const tasks = state.list('codex', undefined, true).reverse().slice(0, 12)
        return json(res, 200, tasks.map(task => {
          const transport = task.state === 'completed' ? task.evidence?.transport ?? 'manual' : undefined
          const codex = transport ? (transport === 'codex-app-server' ? task.evidence : undefined) : task.progress?.codex
          return { id: task.id, purpose: purposeLabel(task.purpose), state: task.state, phase: task.progress?.phase,
            at: task.completedAt ?? task.createdAt, transport, workflowStatus: state.workflows.get(task.workflowId)?.status,
            codex: codex && { model: codex.model, effort: codex.effort, effortSource: codex.effortSource, reroutedModel: codex.reroutedModel } }
        }))
      }
      if (req.method === 'GET' && url.pathname === '/api/tasks') return json(res, 200, state.list(platform, workflowId).map(t => state.summary(t)))
      if (req.method === 'GET' && url.pathname === '/api/workflows') return json(res, 200, [...state.workflows.values()].filter(w => !platform || state.list(platform, w.id, true).length))
      if (req.method === 'GET' && workflowRoute) {
        const workflow = state.workflows.get(workflowRoute[1])
        if (!workflow || platform && !state.list(platform, workflow.id, true).length) throw new Error('WORKFLOW_NOT_FOUND')
        return json(res, 200, workflow)
      }
      if (req.method === 'POST' && workflowRoute?.[2] === 'finish') {
        const input = await body(req)
        return json(res, 200, state.finishWorkflow(workflowRoute[1], input.status))
      }
      if (req.method === 'POST' && url.pathname === '/api/next') {
        const input = await body(req), wait = Math.min(Math.max(Number(input.wait) || 0, 0), 55) * 1000, deadline = Date.now() + wait
        while (!res.destroyed && !stopping) {
          state.expire()
          const task = state.claim({ platform, workflowId, workerId: input.workerId })
          if (task) { traceFor(task).update('claimed'); return json(res, 200, { task: { ...state.summary(task, { lease: true }), prompt: renderPrompt(task) } }) }
          const workflow = workflowId ? state.workflows.get(workflowId) : undefined
          if (workflow && workflow.status !== 'running' || Date.now() >= deadline) return json(res, 200, { task: null, workflow: workflow ?? null })
          await delay(200)
        }
        if (!res.destroyed && !res.writableEnded) json(res, 503, { error: 'RELAY_STOPPING' })
        return
      }
      if (taskRoute) {
        const task = state.get(taskRoute[1], platform)
        if (req.method === 'GET') return json(res, 200, { task: { ...state.summary(task), prompt: renderPrompt(task) } })
        const input = await body(req)
        if (req.method === 'POST' && taskRoute[2] === 'claim') {
          const claimed = state.claim({ id: task.id, platform, workerId: input.workerId })
          traceFor(claimed).update('claimed')
          return json(res, 200, { task: { ...state.summary(claimed, { lease: true }), prompt: renderPrompt(claimed) } })
        }
        if (req.method === 'POST' && taskRoute[2] === 'result') return json(res, 200, { ok: true, task: await submit(task.id, input.leaseToken, input.content, platform) })
        if (req.method === 'POST' && ['renew', 'release'].includes(taskRoute[2])) {
          const changed = state[taskRoute[2]](task.id, input.leaseToken, platform)
          if (taskRoute[2] === 'release') traceFor(changed).update('queued')
          return json(res, 200, { task: state.summary(changed, { lease: true }) })
        }
      }
      const completion = /^\/([a-z0-9-]+)\/(?:v1\/)?(chat\/completions|models)$/u.exec(url.pathname)
      if (completion && platformPattern.test(completion[1])) {
        if (req.method === 'GET' && completion[2] === 'models') return json(res, 200, { object: 'list', data: [{ id: `${completion[1]}-relay`, object: 'model' }] })
        if (req.method === 'POST' && completion[2] === 'chat/completions') {
          const input = await body(req), task = state.enqueue(completion[1], input, req.headers['x-shutong-workflow-id'], req.headers['x-shutong-purpose'] ?? '')
          if (task.state === 'pending') traceFor(task).update('queued')
          const config = await configFor(task.platform)
          if (res.destroyed) { state.cancel(task.id); return }
          const directory = path.join(inbox, task.platform); await fs.mkdir(directory, { recursive: true })
          await fs.writeFile(path.join(directory, `${task.id}.prompt.md`), renderPrompt(task))
          attach(req, res, task, input.stream === true)
          if (config && !stopping) auto(task, config)
          return
        }
      }
      json(res, 404, { error: 'NOT_FOUND' })
    } catch (e) {
      const status = /NOT_FOUND/u.test(e.message) ? 404 : /LEASE|CLAIM|CONFLICT|UNFINISHED|FINISHED/u.test(e.message) ? 409 : /TOO_LARGE/u.test(e.message) ? 413 : 422
      if (!res.headersSent) json(res, status, { error: e.message })
      else res.end()
    }
  })
  let sweeping = false
  const timer = setInterval(async () => {
    if (sweeping || stopping) return
    sweeping = true
    try {
      for (const id of state.expire()) { running.get(id)?.abort(); const task = state.get(id); await archive(task); deliver(task) }
      for (const id of live.keys()) {
        const task = state.get(id)
        if (['failed', 'cancelled'].includes(task.state)) { running.get(id)?.abort(); deliver(task) }
      }
      // File handoff is also leased: <id>.answer.json contains leaseToken and content.
      for (const task of state.list()) {
        if (task.state !== 'leased') continue
        const file = path.join(inbox, task.platform, `${task.id}.answer.json`)
        try { const answer = JSON.parse(await fs.readFile(file, 'utf8')); await submit(task.id, answer.leaseToken, answer.content); await fs.rename(file, `${file}.processed`) }
        catch (e) { if (e.code !== 'ENOENT') log(`文件结果未采用：${task.id} ${e.message}`) }
      }
    } catch (e) { log(e.message) } finally { sweeping = false }
  }, 500)
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) }) }
  catch (e) { clearInterval(timer); unlock(); throw e }
  return { server, state, port: server.address().port, async stop() {
    if (stopping) return
    stopping = true; clearInterval(timer)
    const closed = new Promise(resolve => server.close(resolve))
    const forceClose = setTimeout(() => server.closeAllConnections(), 1500)
    for (const [id, controller] of running) {
      controller.abort()
      const task = state.get(id)
      if (!['completed', 'failed', 'cancelled'].includes(task.state)) { traceFor(task).update('interrupted'); state.cancel(id, 'RELAY_STOPPED') }
      deliver(state.get(id))
    }
    for (const id of live.keys()) {
      const task = state.get(id)
      if (!['completed', 'failed', 'cancelled'].includes(task.state)) { traceFor(task).update('interrupted'); state.cancel(id, 'RELAY_STOPPED') }
      deliver(state.get(id))
    }
    await Promise.allSettled([...jobs]); await closed; clearTimeout(forceClose); unlock()
  } }
}
