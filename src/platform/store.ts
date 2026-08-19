import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { verifyReleaseManifest } from './delivery.ts'
import type { AgentReleaseManifest, BenchmarkRun, PlatformTask } from './types.ts'

async function atomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + randomUUID() + '.tmp'
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, path)
}

async function readJsonFiles<T>(dir: string): Promise<T[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const values: T[] = []
  for (const name of names.filter(name => name.endsWith('.json')).sort()) {
    values.push(JSON.parse(await readFile(join(dir, name), 'utf8')) as T)
  }
  return values
}

export class PlatformStore {
  readonly stateDir: string
  private tasks = new Map<string, PlatformTask>()
  private benchmarks = new Map<string, BenchmarkRun>()
  private releases = new Map<string, AgentReleaseManifest>()

  constructor(stateDir: string) {
    this.stateDir = stateDir
  }

  async initialize(agentIds: string[]): Promise<void> {
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 })
    for (const agentId of agentIds) {
      for (const task of await readJsonFiles<PlatformTask>(join(this.stateDir, 'agents', agentId, 'tasks'))) this.tasks.set(task.id, task)
    }
    for (const run of await readJsonFiles<BenchmarkRun>(join(this.stateDir, 'benchmarks'))) this.benchmarks.set(run.id, run)
    for (const release of await readJsonFiles<AgentReleaseManifest>(join(this.stateDir, 'releases'))) {
      if (!verifyReleaseManifest(release)) throw new Error(`release manifest verification failed: ${release.id}`)
      this.releases.set(release.id, release)
    }
  }

  listTasks(limit = 100, filters: { agentId?: string; source?: PlatformTask['source']; principalId?: string } = {}): PlatformTask[] {
    return [...this.tasks.values()]
      .filter(task => filters.agentId === undefined || task.agentId === filters.agentId)
      .filter(task => filters.source === undefined || task.source === filters.source)
      .filter(task => filters.principalId === undefined || task.principalId === filters.principalId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
  }

  getTask(id: string): PlatformTask | undefined {
    return this.tasks.get(id)
  }

  getTaskByRequestId(requestId: string): PlatformTask | undefined {
    return [...this.tasks.values()].find(task => task.requestId === requestId)
  }

  getTaskByRequest(agentId: string, principalId: string, requestId: string): PlatformTask | undefined {
    return [...this.tasks.values()].find(task => task.agentId === agentId && task.principalId === principalId && task.requestId === requestId)
  }

  async saveTask(task: PlatformTask): Promise<void> {
    await atomicJson(join(this.stateDir, 'agents', task.agentId, 'tasks', task.id + '.json'), task)
    this.tasks.set(task.id, task)
  }

  listBenchmarkRuns(limit = 50): BenchmarkRun[] {
    return [...this.benchmarks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit)
  }

  getBenchmarkRun(id: string): BenchmarkRun | undefined {
    return this.benchmarks.get(id)
  }

  async saveBenchmarkRun(run: BenchmarkRun): Promise<void> {
    await atomicJson(join(this.stateDir, 'benchmarks', run.id + '.json'), run)
    this.benchmarks.set(run.id, run)
  }

  listReleases(limit = 50, agentId?: string): AgentReleaseManifest[] {
    return [...this.releases.values()]
      .filter(release => agentId === undefined || release.agentId === agentId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, limit)
  }

  getRelease(id: string): AgentReleaseManifest | undefined {
    return this.releases.get(id)
  }

  getActiveRelease(agentId: string): AgentReleaseManifest | undefined {
    return this.listReleases(Number.MAX_SAFE_INTEGER, agentId).find(release => release.active)
  }

  async saveRelease(release: AgentReleaseManifest): Promise<void> {
    if (!verifyReleaseManifest(release)) throw new TypeError('refusing to persist an invalid release manifest')
    await atomicJson(join(this.stateDir, 'releases', release.id + '.json'), release)
    this.releases.set(release.id, release)
  }
}
