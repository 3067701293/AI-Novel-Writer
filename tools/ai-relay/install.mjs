import fs from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { platformPattern } from './task-store.mjs'

export async function installMcp({ client, platform = 'codex', port = 8787, configFile, dryRun = false }) {
  if (!['codex', 'claude'].includes(client) || !platformPattern.test(platform)) throw new Error('INVALID_INSTALL_OPTIONS')
  const file = configFile ?? (client === 'codex' ? path.join(process.env.CODEX_HOME ?? path.join(homedir(), '.codex'), 'config.toml')
    : process.platform === 'darwin' ? path.join(homedir(), 'Library/Application Support/Claude/claude_desktop_config.json')
      : process.platform === 'win32' ? path.join(process.env.APPDATA ?? '', 'Claude/claude_desktop_config.json')
        : path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), 'Claude/claude_desktop_config.json'))
  const entry = { command: process.execPath, args: [fileURLToPath(new URL('./relay.mjs', import.meta.url)), 'mcp', '--platform', platform, '--port', String(port)] }
  let old = ''
  try { old = await fs.readFile(file, 'utf8') } catch (e) { if (e.code !== 'ENOENT') throw e }
  let updated
  if (client === 'codex') {
    const section = `[mcp_servers.shutong-relay]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`
    const pattern = /^\[mcp_servers\.(?:shutong-relay|"shutong-relay")\][^\n]*\n[\s\S]*?(?=^\[|$(?![\s\S]))/mu
    if ((old.match(/^\[mcp_servers\.(?:shutong-relay|"shutong-relay")\]/gmu) ?? []).length > 1) throw new Error('DUPLICATE_MCP_CONFIG')
    if (!pattern.test(old) && /shutong-relay/u.test(old)) throw new Error('MCP_CONFIG_REQUIRES_MANUAL_MERGE')
    updated = pattern.test(old) ? old.replace(pattern, section) : old.trimEnd() + '\n\n' + section
  } else {
    const data = old.trim() ? JSON.parse(old) : {}
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.mcpServers && (typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers))) throw new Error('INVALID_MCP_CONFIG')
    updated = JSON.stringify({ ...data, mcpServers: { ...data.mcpServers, 'shutong-relay': entry } }, null, 2) + '\n'
  }
  if (dryRun) return { client, file, entry, changed: updated !== old, dryRun: true }
  if (updated === old) return { client, file, changed: false, restartRequired: true }
  await fs.mkdir(path.dirname(file), { recursive: true })
  const backup = old ? `${file}.shutong-${randomUUID()}.bak` : null
  if (backup) await fs.writeFile(backup, old, { mode: 0o600, flag: 'wx' })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, updated, { mode: 0o600, flag: 'wx' })
    const current = await fs.readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e })
    if (current !== old) throw new Error('MCP_CONFIG_CHANGED_RETRY')
    await fs.rename(temporary, file)
  } finally { await fs.rm(temporary, { force: true }) }
  return { client, file, backup, changed: true, restartRequired: true }
}
