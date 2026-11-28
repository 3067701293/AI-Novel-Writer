import { BrowserWindow, ipcMain } from 'electron'
import { getCurrentProjectPath, getProjectDb } from '../database'
import { projectAccess } from '../services/project-access'
import { SharedProjectService } from '../services/shared-project-service'
import type { ProjectSessionContext } from '../../src/shared/ipc-channels'
import type { SharedProjectCommit, SharedProjectTarget } from '../../src/shared/shared-project'

export const sharedProjectService = new SharedProjectService({
  connect(projectPath) {
    const active = projectAccess.captureCurrentSession()
    if (!active) throw new Error('PROJECT_NOT_OPEN')
    if (!projectAccess.sameCanonicalProjectRoot(projectPath, active.rootPath)) throw new Error('SHARED_PROJECT_NOT_OPEN')
    const session = { projectId: active.projectId, leaseId: active.leaseId, projectPath: active.rootPath }
    projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())
    return session
  },
  database(session) {
    projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())
    const database = getProjectDb()
    if (!database) throw new Error('PROJECT_NOT_OPEN')
    return database
  },
  changed(event) {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('shared-project:changed', event)
    }
  },
})

export function registerSharedProjectController(): void {
  ipcMain.handle('shared-project:describe', (_event, projectPath: string) => sharedProjectService.describe(projectPath))
  ipcMain.handle('shared-project:read', (_event, target: SharedProjectTarget, session: ProjectSessionContext) =>
    sharedProjectService.read(session, target))
  ipcMain.handle('shared-project:commit', (_event, request: SharedProjectCommit, session: ProjectSessionContext) =>
    sharedProjectService.commit(session, request))
  ipcMain.handle('shared-project:history', (_event, ...args: unknown[]) =>
    sharedProjectService.history(args.at(-1) as ProjectSessionContext,
      args.length > 1 ? args[0] as { before?: number; limit?: number } | undefined : undefined))
  ipcMain.handle('shared-project:change', (_event, operationId: string, session: ProjectSessionContext) =>
    sharedProjectService.change(session, operationId))
}
