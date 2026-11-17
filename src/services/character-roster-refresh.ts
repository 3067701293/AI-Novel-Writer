import type { CharacterRosterSnapshot } from '../shared/character-roster'
import type { ProjectSessionContext } from '../shared/ipc-channels'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../shared/project-session-context'
import { useCharacterStore } from '../stores/character-store'
import { useProjectStore } from '../stores/project-store'

/** Reconcile a read-only roster view with the editable cache, including missed refresh events. */
export async function refreshCharacterRosterIfStale(
  session: ProjectSessionContext,
  snapshot?: CharacterRosterSnapshot,
): Promise<void> {
  if (!sameProjectSessionContext(session, projectSessionContextFromProject(useProjectStore.getState().currentProject))) return
  const store = useCharacterStore.getState()
  if (snapshot
    && sameProjectSessionContext(store.dataProjectSession, session)
    && store.loaded
    && store.lastError === null
    && store.rosterRevision !== null && store.rosterRevision >= snapshot.revision
    && (snapshot.identityRevision === undefined
      || (store.identityRevision !== null && store.identityRevision >= snapshot.identityRevision))
  ) return

  // The store's session guard and three-way merge preserve local edits and stable IDs.
  await store.load(session.projectPath, session)
}
