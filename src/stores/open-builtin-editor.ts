import { useEditorStore } from './editor-store'
import { useProjectStore } from './project-store'
import { projectSessionContextFromProject } from '../shared/project-session-context'
import { refreshCharacterRosterIfStale } from '../services/character-roster-refresh'

/** 打开内置编辑器 */
export function openBuiltinEditor(
  id: string,
  name: string,
  type: 'chapter-card' | 'character' | 'world-building' | 'version-history' | 'narrative-thread',
  narrativeThreadView?: 'plot-tree' | 'plans',
  chapterNumber?: number,
): void {
  const project = useProjectStore.getState().currentProject
  const projectKey = project?.path
  if (!projectKey) return
  useEditorStore.getState().openFile({
    id,
    name,
    type,
    ...(type === 'narrative-thread'
      ? { narrativeThreadView: narrativeThreadView ?? 'plans' }
      : {}),
    ...(type === 'chapter-card' && chapterNumber !== undefined ? { chapterNumber } : {}),
    projectKey,
  })
  const session = projectSessionContextFromProject(project)
  if (type === 'character' && session) {
    void refreshCharacterRosterIfStale(session).catch(error => console.warn('[Cast] Could not refresh the roster.', error))
  }
}
