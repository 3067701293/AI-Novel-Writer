import { spawn, execFile } from 'node:child_process'

// No shell: prompts containing quotes, $, or backticks remain data on every OS.
export function startProcess(command, args, { cwd, signal, timeoutMs = 1_200_000, maxBytes = 16 * 1024 * 1024 } = {}) {
  signal?.throwIfAborted()
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('INVALID_TIMEOUT')
  const child = spawn(command, args, { cwd, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
  let stdout = '', stderr = '', failure, killTimer, settled = false
  const kill = force => {
    if (!child.pid) return
    try {
      if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', ...(force ? ['/F'] : [])], () => {})
      else process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM')
    } catch (e) { if (e.code !== 'ESRCH') failure ??= e }
  }
  const stop = error => {
    if (settled || failure) return
    failure = error
    kill(false)
    killTimer = setTimeout(() => kill(true), 1000)
  }
  const abort = () => stop(new Error('TASK_CANCELLED'))
  const timer = setTimeout(() => stop(new Error('TASK_TIMEOUT')), timeoutMs)
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const done = new Promise((resolve, reject) => {
    child.on('error', error => { failure ??= error })
    child.stdout.on('data', chunk => {
      if (Buffer.byteLength(stdout) + Buffer.byteLength(chunk) > maxBytes) stop(new Error('OUTPUT_TOO_LARGE'))
      else stdout += chunk
    })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16_384) })
    child.stdin.on('error', () => {})
    child.on('close', (code, terminationSignal) => {
      // The group may outlive its parent when a descendant ignores SIGTERM.
      if (failure) kill(true)
      settled = true; clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener('abort', abort)
      if (failure) reject(failure)
      else if (code !== 0) reject(new Error(`CLI_EXIT_${code ?? terminationSignal}: ${stderr.slice(-2000)}`))
      else resolve({ stdout, stderr })
    })
  })
  // Consumers may do RPC setup before awaiting done.
  done.catch(() => {})
  return { child, done, stop }
}
