import { ipc } from './ipc-client'
import { globalEventBus } from '../shared/event-bus'
import { sameProjectSessionContext, projectSessionContextFromProject } from '../shared/project-session-context'
import { parseResourceUri } from '../shared/project-paths'
import { useProjectStore } from '../stores/project-store'
import { useEditorStore } from '../stores/editor-store'
import { useCharacterStore } from '../stores/character-store'
import { useDraftStore } from '../stores/draft-store'
import { useLocaleStore } from '../stores/locale-store'
import type { NovelConfig } from '../shared/ipc-channels'
import type { CharacterRosterSnapshot } from '../shared/character-roster'
import type { SharedProjectChangeEvent } from '../shared/shared-project'

/** Public so races with project switches and unsaved editor buffers can be tested directly. */
export async function refreshSharedProject(event: SharedProjectChangeEvent): Promise<void> {
  const session = event.projectSession
  const current = () => sameProjectSessionContext(session,
    projectSessionContextFromProject(useProjectStore.getState().currentProject))
  if (!current()) return
  const coreChanged = event.targets.some(target => target.kind === 'config')
  if (coreChanged) {
    const config = await ipc.invokeWithProjectSession(session, 'shared-project:read', { kind: 'config' })
    if (!current()) return
    useProjectStore.getState().adoptRemoteNovelConfig(config.value as NovelConfig, session)
  }
  for (const target of event.targets) {
    if (target.kind !== 'architecture' && target.kind !== 'characters') continue
    const document = await ipc.invokeWithProjectSession(session, 'shared-project:read', target)
    if (!current()) return
    const key = target.kind === 'characters' ? 'characters' : target.section
    const roster = target.kind === 'characters' ? document.value as CharacterRosterSnapshot : null
    const content = roster ? roster.status === 'ready' ? roster.renderedMarkdown : roster.legacyMarkdown ?? ''
      : document.value as string
    useEditorStore.setState(state => ({
      tabs: state.tabs.map(tab => {
        const address = parseResourceUri(tab.filePath ?? '')
        if (tab.projectKey !== session.projectPath || (tab.projectSessionLease && tab.projectSessionLease !== session.leaseId)
          || address?.kind !== 'core' || address.key !== key || tab.dirty) return tab
        return { ...tab, content, savedContent: content,
          contentRevision: (tab.contentRevision ?? 0) + 1 }
      }),
    }))
    if (target.kind === 'architecture') {
      globalEventBus.emit('ARCH_FILE_UPDATED', { fileName: target.section + '.md',
        projectPath: session.projectPath, projectSession: session, runId: 'shared:' + event.operationId })
    }
  }
  await Promise.all([
    ...(event.targets.some(target => target.kind === 'characters')
      ? [useCharacterStore.getState().load(session.projectPath, session)] : []),
    ...(event.targets.some(target => target.kind === 'draft')
      ? [useDraftStore.getState().loadAllDrafts(session.projectPath, session)] : []),
    useProjectStore.getState().refreshFileTree(session.projectPath, undefined, session),
  ])
  if (!current()) return
  if (event.targets.some(target => target.kind === 'characters')) {
    globalEventBus.emit('ARCH_FILE_UPDATED', { fileName: 'characters.md',
      projectPath: session.projectPath, projectSession: session, runId: 'shared:' + event.operationId })
  }
  globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'],
    projectPath: session.projectPath, projectSession: session })
  const text = useLocaleStore.getState().text
  globalEventBus.emit('SYSTEM_NOTICE', { level: 'info', message: text(
    '外部 Agent 的修改已保存并刷新；本地未保存的编辑已保留，请核对后再保存。',
    'External agent changes were saved and refreshed. Unsaved local edits were preserved; review them before saving.',
  ) })
}

export function subscribeSharedProjectChanges(): () => void {
  let queue = Promise.resolve()
  return ipc.on('shared-project:changed', event => {
    queue = queue.then(() => refreshSharedProject(event)).catch(() => {
      if (!sameProjectSessionContext(event.projectSession,
        projectSessionContextFromProject(useProjectStore.getState().currentProject))) return
      const text = useLocaleStore.getState().text
      globalEventBus.emit('SYSTEM_NOTICE', { level: 'warn', message: text(
        '外部修改已保存，界面刷新失败。请重新打开作品以查看最新内容。',
        'External changes were saved, but the view could not refresh. Reopen the project to see the latest content.',
      ) })
    })
  })
}
