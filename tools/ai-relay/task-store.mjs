import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

const terminal = new Set(['completed', 'cancelled', 'failed'])
export const platformPattern = /^[a-z0-9][a-z0-9-]{0,31}$/
const assert = (condition, code) => { if (!condition) throw new Error(code) }
export function validateResult(task, value) {
  assert(typeof value === 'string' && value.trim(), 'EMPTY_CONTENT')
  assert(Buffer.byteLength(value) <= 16 * 1024 * 1024, 'OUTPUT_TOO_LARGE')
  const content = task.json ? value.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/u, '$1') : value.trim()
  if (task.json) {
    let parsed
    try { parsed = JSON.parse(content) } catch { throw new Error('INVALID_RESULT_JSON') }
    assert(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed), 'RESULT_JSON_OBJECT_REQUIRED')
  }
  return content
}

/** Synchronous atomic transitions keep concurrent HTTP/MCP claims exclusive. */
export class RelayState {
  constructor(directory, { now = Date.now, leaseMs = 600_000, taskTimeoutMs = 3_600_000 } = {}) {
    this.directory = directory; this.now = now; this.leaseMs = leaseMs; this.taskTimeoutMs = taskTimeoutMs
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.file = path.join(directory, 'relay-state.json')
    this.tasks = new Map(); this.workflows = new Map()
    this.lastSaved = JSON.stringify({ version: 1, tasks: [], workflows: [] })
    if (fs.existsSync(this.file)) {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      assert(data.version === 1 && Array.isArray(data.tasks) && Array.isArray(data.workflows), 'RELAY_STATE_INVALID')
      for (const task of data.tasks) {
        assert(typeof task.id === 'string' && platformPattern.test(task.platform), 'RELAY_STATE_INVALID')
        if (!terminal.has(task.state)) {
          task.state = 'interrupted'; task.lease = null; task.error = 'RELAY_RESTARTED_RETRY_IN_SHUTONG'
          if (task.progress) {
            const sequence = task.progress.sequence + 1, at = now()
            task.progress = { ...task.progress, sequence, at, phase: 'interrupted',
              events: [...task.progress.events, { sequence, at, attempt: task.attempts, phase: 'interrupted' }].slice(-48) }
          }
        }
        this.tasks.set(task.id, task)
      }
      for (const workflow of data.workflows) {
        if (workflow.status === 'running') workflow.status = 'interrupted'
        this.workflows.set(workflow.id, workflow)
      }
      this.save()
    }
  }
  save() {
    const temp = `${this.file}.${randomUUID()}.tmp`
    const serialized = JSON.stringify({ version: 1, tasks: [...this.tasks.values()], workflows: [...this.workflows.values()] })
    try {
      fs.writeFileSync(temp, serialized, { mode: 0o600, flush: true })
      fs.renameSync(temp, this.file)
      this.lastSaved = serialized
    } catch (error) {
      if (this.lastSaved) {
        const old = JSON.parse(this.lastSaved)
        this.tasks = new Map(old.tasks.map(t => [t.id, t])); this.workflows = new Map(old.workflows.map(w => [w.id, w]))
      }
      throw error
    } finally { fs.rmSync(temp, { force: true }) }
  }
  enqueue(platform, body, workflowId, purpose = '') {
    assert(platformPattern.test(platform), 'INVALID_PLATFORM')
    assert(Array.isArray(body.messages) && body.messages.length > 0, 'MESSAGES_REQUIRED')
    assert(body.messages.every(m => m && typeof m.role === 'string' && (typeof m.content === 'string' || Array.isArray(m.content))), 'INVALID_MESSAGES')
    assert(!body.response_format || ['text', 'json_object'].includes(body.response_format.type), 'UNSUPPORTED_RESPONSE_FORMAT')
    assert(!workflowId || typeof workflowId === 'string' && /^[\w:.-]{1,200}$/u.test(workflowId), 'INVALID_WORKFLOW_ID')
    assert(typeof purpose === 'string' && /^[\w:.-]{0,160}$/u.test(purpose), 'INVALID_TASK_PURPOSE')
    const request = { ...body }
    delete request.stream
    const requestHash = createHash('sha256').update(JSON.stringify({ platform, request, ...(purpose ? { purpose } : {}) })).digest('hex')
    const previous = workflowId && [...this.tasks.values()].find(t => t.workflowId === workflowId && t.requestHash === requestHash)
    if (previous) {
      if (['interrupted', 'failed', 'cancelled'].includes(previous.state)) {
        previous.state = 'pending'; previous.error = null; previous.deadline = this.now() + this.taskTimeoutMs; this.save()
        const workflow = this.workflows.get(workflowId)
        if (workflow && workflow.status !== 'completed') { workflow.status = 'running'; delete workflow.completedAt; this.save() }
      }
      return previous
    }
    const task = { id: randomUUID(), platform, model: String(body.model ?? platform), messages: body.messages, purpose,
      json: body.response_format?.type === 'json_object', workflowId: workflowId || null, requestHash, state: 'pending',
      createdAt: this.now(), deadline: this.now() + this.taskTimeoutMs, lease: null, attempts: 0, error: null }
    if (workflowId) {
      const workflow = this.workflows.get(workflowId)
      assert(!workflow || workflow.status !== 'completed', 'WORKFLOW_ALREADY_FINISHED')
      if (workflow && workflow.status !== 'running') { workflow.status = 'running'; delete workflow.completedAt }
      if (!workflow) this.workflows.set(workflowId, { id: workflowId, status: 'running', createdAt: this.now() })
    }
    this.tasks.set(task.id, task); this.save(); return task
  }
  get(id, platform) {
    const task = this.tasks.get(id)
    assert(task && (!platform || task.platform === platform), 'TASK_NOT_FOUND')
    return task
  }
  list(platform, workflowId, includeHistory = false) {
    return [...this.tasks.values()].filter(t => (!platform || t.platform === platform) && (!workflowId || t.workflowId === workflowId)
      && (includeHistory || !terminal.has(t.state))).sort((a, b) => a.createdAt - b.createdAt)
  }
  expire() {
    const expired = [], now = this.now()
    let changed = false
    for (const task of this.tasks.values()) {
      if (terminal.has(task.state) || task.state === 'interrupted') continue
      if (task.deadline <= now) { task.state = 'failed'; task.error = 'TASK_TIMEOUT'; task.lease = null; expired.push(task.id); changed = true }
      else if (task.lease && task.lease.expiresAt <= now) { task.lease = null; task.state = 'pending'; changed = true }
    }
    for (const id of expired) {
      const workflow = this.workflows.get(this.tasks.get(id).workflowId)
      if (workflow?.status === 'running') workflow.status = 'interrupted'
    }
    if (changed) this.save()
    return expired
  }
  claim({ platform, workflowId, workerId, id, automatic = false }) {
    this.expire()
    assert(typeof workerId === 'string' && workerId.length > 0 && workerId.length <= 200, 'WORKER_ID_REQUIRED')
    const task = id ? this.get(id, platform) : this.list(platform, workflowId).find(t => t.state === 'pending')
    if (!task) return null
    assert(task.state === 'pending', 'TASK_ALREADY_CLAIMED')
    task.state = automatic ? 'auto' : 'leased'; task.attempts += 1
    task.lease = { workerId, token: randomUUID(), expiresAt: Math.min(task.deadline, this.now() + this.leaseMs) }
    this.save(); return task
  }
  authorized(id, token, platform) {
    this.expire()
    const task = this.get(id, platform)
    assert(task.lease?.token === token && ['auto', 'leased'].includes(task.state), 'TASK_LEASE_STALE')
    return task
  }
  renew(id, token, platform) {
    const task = this.authorized(id, token, platform)
    task.lease.expiresAt = Math.min(task.deadline, this.now() + this.leaseMs); this.save(); return task
  }
  release(id, token, platform, reason = null) {
    const task = this.authorized(id, token, platform)
    task.state = 'pending'; task.lease = null; task.error = reason; this.save(); return task
  }
  complete(id, token, value, platform, evidence) {
    const task = this.get(id, platform)
    // Lost acknowledgements are retried with the same lease and exact content.
    if (task.state === 'completed') {
      assert(task.completedToken === token && task.content === validateResult(task, value), 'TASK_RESULT_CONFLICT')
      return task
    }
    this.authorized(id, token, platform)
    const content = validateResult(task, value)
    Object.assign(task, { state: 'completed', content, completedToken: token, completedAt: this.now(), lease: null, error: null })
    if (evidence) task.evidence = evidence
    this.save(); return task
  }
  cancel(id, error = 'TASK_CANCELLED') {
    const task = this.get(id)
    if (terminal.has(task.state)) return
    task.state = error === 'TASK_CANCELLED' ? 'cancelled' : 'failed'; task.error = error; task.lease = null
    const workflow = this.workflows.get(task.workflowId)
    if (workflow?.status === 'running') workflow.status = 'interrupted'
    this.save()
  }
  finishWorkflow(id, status) {
    assert(['completed', 'failed', 'cancelled'].includes(status), 'INVALID_WORKFLOW_STATUS')
    const workflow = this.workflows.get(id)
    assert(workflow, 'WORKFLOW_NOT_FOUND')
    assert(['running', 'interrupted', status].includes(workflow.status), 'WORKFLOW_STATUS_CONFLICT')
    assert(status !== 'completed' || this.list(undefined, id, true).every(t => t.state === 'completed'), 'WORKFLOW_HAS_UNFINISHED_TASKS')
    Object.assign(workflow, { status, completedAt: this.now() }); this.save(); return workflow
  }
  summary(task, { lease = false } = {}) {
    return { id: task.id, platform: task.platform, model: task.model, json: task.json, workflowId: task.workflowId,
      purpose: task.purpose ?? '', ...(task.progress ? { progress: task.progress } : {}),
      state: task.state, createdAt: new Date(task.createdAt).toISOString(), attempts: task.attempts, error: task.error,
      ...(lease ? { leaseToken: task.lease?.token, leaseExpiresAt: task.lease?.expiresAt } : {}) }
  }
}

export function lockRelay(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const file = path.join(directory, 'relay.lock'), identity = { pid: process.pid, token: randomUUID() }
  try { fs.writeFileSync(file, JSON.stringify(identity), { flag: 'wx', mode: 0o600 }) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    const old = JSON.parse(fs.readFileSync(file, 'utf8'))
    try { process.kill(old.pid, 0); throw new Error('RELAY_ALREADY_RUNNING') }
    catch (e) { if (e.code !== 'ESRCH') throw e }
    fs.unlinkSync(file)
    fs.writeFileSync(file, JSON.stringify(identity), { flag: 'wx', mode: 0o600 })
  }
  return () => { if (JSON.parse(fs.readFileSync(file, 'utf8')).token === identity.token) fs.unlinkSync(file) }
}
