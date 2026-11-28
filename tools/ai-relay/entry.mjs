import path from 'node:path'
import fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { platformPattern } from './task-store.mjs'

const directory = path.dirname(fileURLToPath(import.meta.url))
const [mode, ...args] = process.argv.slice(2)
const flag = name => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1] }
const port = Number(flag('port') ?? process.env.AI_RELAY_PORT ?? 8787)
const platform = flag('platform')
const configPath = path.resolve(flag('config') ?? process.env.AI_RELAY_CONFIG ?? path.join(directory, 'relay.config.json'))
try {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须为 1–65535 的整数。')
  if (platform && !platformPattern.test(platform)) throw new Error('平台名只能用小写字母、数字和连字符。')
  if (mode === 'serve') {
    const { createRelay } = await import('./server.mjs')
    const relay = await createRelay({ port, inbox: path.resolve(flag('inbox') ?? process.env.AI_RELAY_DIR ?? path.join(homedir(), 'ai-relay-inbox')),
      configPath })
    console.error(`书童转发站：http://127.0.0.1:${relay.port}/`)
    const stop = () => relay.stop().catch(e => { console.error(e.message); process.exitCode = 1 })
    process.once('SIGTERM', stop); process.once('SIGINT', stop)
  } else if (mode === 'mcp') {
    const { serveMcp } = await import('./mcp.mjs'); serveMcp({ port, platform })
  } else if (mode === 'install') {
    const { installMcp } = await import('./install.mjs')
    console.log(await installMcp({ client: flag('client') ?? 'codex', platform: platform ?? 'codex', port, configFile: flag('config-file'), dryRun: args.includes('--dry-run') }))
  } else if (mode === 'doctor') {
    const { probeCodex } = await import('./codex-settings.mjs')
    const data = await fs.readFile(configPath, 'utf8').then(JSON.parse, error => { if (error.code !== 'ENOENT') throw error })
    const config = data?.channels?.codex ?? {}
    console.log(JSON.stringify({ mode: config.mode ?? 'unconfigured', ...(await probeCodex({ ...config, command: flag('command') ?? config.command })) }, null, 2))
  } else throw new Error('用法：node relay.mjs serve|mcp|install|doctor [--port 8787] [--platform codex]')
} catch (e) { console.error(e.code === 'EADDRINUSE' ? `端口 ${port} 已占用，请用 --port 换一个端口。` : e.message); process.exitCode = 1 }
