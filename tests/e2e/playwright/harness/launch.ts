import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface FreshLaunchPaths { readonly tempRoot: string; readonly profilePath: string; readonly engineStorePath: string }

export async function createFreshLaunchPaths(prefix = 'emerald-pw-'): Promise<FreshLaunchPaths> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  const profilePath = path.join(tempRoot, 'profile')
  const engineStorePath = path.join(tempRoot, 'engine-store')
  await fs.mkdir(profilePath, { mode: 0o700 })
  await fs.mkdir(engineStorePath, { mode: 0o700 })
  return { tempRoot, profilePath, engineStorePath }
}

export async function cleanupLaunchPaths(paths: FreshLaunchPaths): Promise<void> {
  await fs.rm(paths.tempRoot, { recursive: true, force: true })
}
