#!/usr/bin/env node
// Explicit, opt-in real-account verification. Never run as part of offline tests.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright'
import { createIsolatedRoots, isolatedEnvironment, launchArgs, quit } from '../../scripts/redesign/drive.mjs'
import { chooseProjectDirectoryGrant } from '../../scripts/project-directory-grant.mjs'
import { dismissStartupNotice, waitForShell } from '../../scripts/redesign/pages/shell.mjs'
import * as stage from '../../scripts/redesign/pages/stage.mjs'
import * as blueprint from '../../scripts/redesign/pages/blueprint.mjs'
import * as runSheet from '../../scripts/redesign/pages/run-sheet.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const option = name => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1] }
const out = path.resolve(option('out') ?? path.join(root, '.runtime/ai-relay/real-cli'))
const mode = option('mode') ?? 'cli'
const port = Number(option('port') ?? 18787)
const command = option('command') ?? 'claude'
const model = option('model')
await fs.mkdir(out, { recursive: true })
const roots = createIsolatedRoots(path.join(out, 'isolated'))
const config = path.join(out, 'relay.config.json')
await fs.writeFile(config, JSON.stringify({ channels: { verify: mode === 'app-server'
  ? { mode: 'app-server', command, ...(model ? { model } : {}), timeoutMinutes: 10 }
  : { mode: 'cli', command, args: /codex(?:\.exe)?$/u.test(command)
    ? ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral', '--output-last-message', '{output}', ...(model ? ['-m', model] : []), '-']
    : ['-p', '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands', '--no-session-persistence', ...(model ? ['--model', model] : [])], timeoutMinutes: 10 } } }))
const inbox = path.join(out, 'inbox')
const relay = spawn(process.execPath, [path.join(root, 'tools/ai-relay/relay.mjs'), 'serve'], {
  cwd: root, env: { ...process.env, AI_RELAY_PORT: String(port), AI_RELAY_DIR: inbox, AI_RELAY_CONFIG: config }, stdio: ['ignore', 'pipe', 'pipe'],
})
let relayLog = '', appLog = '', app, page
relay.stdout.on('data', b => { relayLog += b })
relay.stderr.on('data', b => { relayLog += b; process.stdout.write(b) })
const result = { realAccount: true, mode, command, model: model ?? 'CLI default', startedAt: new Date().toISOString(), roots, status: 'running' }
const invoke = (page, channel, ...args) => page.evaluate(({ channel, args }) => window.aiNovelAPI.invoke(channel, ...args), { channel, args })
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/tasks`)).ok) break } catch {}
    assert.ok(i < 60, 'relay did not start'); await delay(100)
  }
  app = await electron.launch({ cwd: root, args: launchArgs(roots), env: isolatedEnvironment(roots), timeout: 60_000 })
  app.process().stdout.on('data', b => { appLog += b })
  app.process().stderr.on('data', b => { appLog += b })
  page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', e => { appLog += '\n' + e.stack })
  await page.setViewportSize({ width: 1440, height: 900 })
  await waitForShell(page, 60_000)
  await dismissStartupNotice(page)
  assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), roots.userData)
  const name = '自动写章验收'
  const grant = await chooseProjectDirectoryGrant(app, page, roots.projects)
  const created = await invoke(page, 'project:create', { parentGrantId: grant.grantId, name, genre: '悬疑', targetAudience: '成年读者', writingLanguage: 'zh-CN' }, randomUUID(), null)
  assert.equal(created.success, true, created.error)
  const opened = await invoke(page, 'project:open', created.projectPath, randomUUID(), null)
  assert.equal(opened.success, true, opened.error)
  const session = { projectId: created.projectId, projectPath: created.projectPath, leaseId: opened.project.sessionLease }
  const profile = { id: 'relay-real-verification', name: '真实账号自动写章', provider: 'custom', protocol: 'openai', modelName: model ?? 'verify-relay', baseUrl: `http://127.0.0.1:${port}/verify/v1`, apiKey: 'local-relay', maxTokens: 8192, temperature: 0.7, purposes: ['generation'] }
  assert.equal((await invoke(page, 'llm:save-model', profile)).success, true)
  assert.equal((await invoke(page, 'llm:set-default-model', profile.id)).success, true)
  assert.equal((await invoke(page, 'db:project-core-update', {
    totalChapters: 1, wordsPerChapter: 3000, coreOutline: '测绘师林岚去废灯塔核对父亲的潮位表，发现旧钟提前一刻。她用实测推翻守塔人的潮汐解释，在钟座发现被移动过的地图，决定次日查港务局原始记录。',
    premise: '林岚要查清废灯塔为何仍然报时。', worldbuilding: '旧港依靠潮位表安排船只进出；灯塔已经停用，守塔人周叔独自管理旧物。没有魔法。',
    synopsis: '林岚进塔核对潮位表，与周叔交谈后测量钟声和水痕，从钟座找到父亲地图被移动的证据，暂不揭示真凶。',
    protagonistProfile: '林岚，测绘师，谨慎，坚持以测量核实传言。', narrativePOV: 'third_limited', writingLanguage: 'zh-CN',
  }, created.projectPath, session)).success, true)
  const roster = await invoke(page, 'db:character-roster-read', created.projectPath, session)
  const entries = [['林岚', 'protagonist', '查清父亲地图被人改动的缘由'], ['周叔', 'supporting', '保住灯塔与旧港的秘密']].map(([name, role, motivation]) => ({ characterId: `draft:${randomUUID()}`, name, role, motivation, gender: '', age: '', appearance: '', personality: '', background: '', abilities: '', relationships: [], arc: '', notes: '' }))
  assert.equal((await invoke(page, 'db:character-roster-commit', { operationId: randomUUID(), expectedRevision: roster.revision, expectedIdentityRevision: roster.identityRevision, schemaVersion: 1, intent: 'manual_edit', entries }, created.projectPath, session)).success, true)
  assert.equal((await invoke(page, 'db:blueprint-upsert', { chapterNumber: 1, title: '提前一刻的钟', role: '开端', purpose: '核实灯塔钟声与潮位表的矛盾', characters: ['林岚', '周叔'], relationships: [], keyEvents: '林岚带父亲的潮位表到废灯塔，与周叔交谈；她核对水痕与钟表，证明钟声提前一刻，发现钟座下的旧地图被人移动；她收好证据，决定次日查港务局原始记录。', suspenseHook: '地图背面出现一个不属于父亲的日期。' }, created.projectPath, session)).success, true)
  await page.reload(); await waitForShell(page, 60_000)
  await stage.openFromLibrary(page, name)
  const activeSession = (await invoke(page, 'shared-project:describe', created.projectPath)).session
  await blueprint.open(page)
  await blueprint.writeNext(page)
  console.log('Real chapter workflow started')
  await runSheet.waitForRunDone(page, 12 * 60_000)
  const drafts = await invoke(page, 'db:draft-list', 1, created.projectPath, activeSession)
  assert.equal(drafts.length, 1, 'one saved draft')
  const draft = await invoke(page, 'db:draft-get-full', drafts[0].id, created.projectPath, activeSession)
  const content = draft.content ?? draft.body
  assert.equal(typeof content, 'string')
  assert.ok((content.match(/\p{Script=Han}/gu) ?? []).length >= 2100, 'full-length chapter')
  const files = await fs.readdir(path.join(inbox, '_done'))
  const answers = await Promise.all(files.filter(n => n.endsWith('.done.answer.md')).map(async name => ({ name, content: await fs.readFile(path.join(inbox, '_done', name), 'utf8') })))
  assert.ok(answers.length >= 2, 'short outline and prose were both generated')
  assert.ok(answers.some(a => a.content === content), 'relay answer exactly matches saved DB prose')
  const journal = JSON.parse(await fs.readFile(path.join(inbox, 'relay-state.json'), 'utf8'))
  const workflow = journal.workflows.at(-1)
  assert.equal(workflow.status, 'completed', 'desktop explicitly confirmed workflow completion after saving')
  const calls = journal.tasks.filter(t => t.workflowId === workflow.id)
  assert.ok(calls.length >= 2 && calls.every(t => t.state === 'completed'), 'all workflow calls completed')
  assert.equal(await page.evaluate(() => document.visibilityState), 'visible')
  await page.screenshot({ path: path.join(out, 'chapter-saved.png') })
  await fs.writeFile(path.join(out, 'chapter.txt'), content)
  Object.assign(result, { status: 'passed', projectPath: created.projectPath, draftId: drafts[0].id, version: drafts[0].version, chars: content.length, hanCharacters: (content.match(/\p{Script=Han}/gu) ?? []).length, sha256: createHash('sha256').update(content).digest('hex'), modelCalls: calls.length, workflowId: workflow.id, desktopWorkflowStatus: workflow.status, evidence: calls.map(t => t.evidence), exactDatabaseMatch: true })
  console.log(JSON.stringify(result))
} catch (e) {
  Object.assign(result, { status: 'failed', error: e.stack })
  await page?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {})
  if (page) await fs.writeFile(path.join(out, 'failure.aria.txt'), await page.locator('body').ariaSnapshot().catch(() => ''))
  process.exitCode = 1
  console.error(e.stack)
} finally {
  if (app) result.quit = await quit(app)
  relay.kill('SIGTERM')
  await fs.writeFile(path.join(out, 'relay.log'), relayLog)
  await fs.writeFile(path.join(out, 'electron.log'), appLog)
  result.completedAt = new Date().toISOString()
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(result, null, 2))
}
