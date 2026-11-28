import type { Locale } from '../../i18n/types'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { resolveWritingLanguage } from '../../shared/writing-language'
import { sameProjectSessionContext, projectSessionContextFromProject } from '../../shared/project-session-context'
import { useProjectStore } from '../../stores/project-store'
import { freezeWritingSkillsSnapshot } from '../agent/writing-skill-bindings'
import type { ChapterInfo } from './chapter-workflow'
import { GenerateDraftCommand } from './commands/generate-draft.command'

/** Read-only export: no generation model, workflow, creation log, or draft is created. */
export async function exportChapterPrompt(chapter: ChapterInfo, session: ProjectSessionContext, locale: Locale): Promise<string> {
  const project = useProjectStore.getState().currentProject
  const current = () => sameProjectSessionContext(session, projectSessionContextFromProject(useProjectStore.getState().currentProject))
  if (!project || chapter.projectPath !== session.projectPath || !current()) throw new Error('PROJECT_SESSION_STALE')
  const writingLanguage = resolveWritingLanguage(project.novelConfig.writingLanguage)
  const writingSkills = await freezeWritingSkillsSnapshot(session, writingLanguage)
  if (!current()) throw new Error('PROJECT_SESSION_STALE')
  const prompt = await new GenerateDraftCommand(chapter).exportPrompt({
    step: {},
    context: { runId: crypto.randomUUID(), projectPath: session.projectPath, projectSession: Object.freeze({ ...session }),
      writingLanguage, uiLocale: locale, writingSkills, data: {}, cancelled: false },
    callbacks: { log: () => undefined, setProgress: () => undefined, appendText: () => undefined },
  })
  if (!current()) throw new Error('PROJECT_SESSION_STALE')
  return prompt
}
