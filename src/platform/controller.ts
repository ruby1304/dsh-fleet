import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { agentConfigHash, loadAgentPlatformConfig } from './config.ts'
import { AuditLog } from './audit.ts'
import { evaluateTask, loadBenchmarkSuite } from './benchmark.ts'
import { parseLogQuery } from './log-query.ts'
import { buildTaskPrompt, parseTaskInput } from './task-input.ts'
import { PlatformAgentRunner } from './runtime.ts'
import { runDeterministicTask } from './deterministic.ts'
import {
  DELIVERY_ENVIRONMENTS,
  DELIVERY_POLICY_VERSION,
  createReleaseManifest,
  freezeReleaseManifest,
  promoteReleaseManifest,
  recordReleaseVerification as recordReleaseVerificationManifest,
  rollbackReleaseManifest,
  sealReleaseManifest,
} from './delivery.ts'
import { PlatformStore } from './store.ts'
import type {
  AgentPlatformConfig,
  AgentReleaseManifest,
  AgentRunner,
  AgentSummary,
  BenchmarkRun,
  BusinessAgentConfig,
  DeliveryEnvironment,
  PlatformSnapshot,
  PlatformTask,
  ReleaseVerificationKind,
  LogQuery,
} from './types.ts'

const now = (): string => new Date().toISOString()
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

async function fileSha256(path: string): Promise<string | undefined> {
  try { return createHash('sha256').update(await readFile(path)).digest('hex') }
  catch { return undefined }
}

async function benchmarkIdentity(agent: BusinessAgentConfig, suite: Awaited<ReturnType<typeof loadBenchmarkSuite>>): Promise<Pick<BenchmarkRun, 'suiteSha256' | 'configHash' | 'runnerKind' | 'provider' | 'model' | 'harnessSha256'>> {
  const harnessPath = agent.runner.kind === 'kimi-code' ? agent.runner.agentFile : agent.runner.cordisPath
  const harnessSha256 = await fileSha256(harnessPath)
  return {
    ...(suite.sourceSha256 === undefined ? {} : { suiteSha256: suite.sourceSha256 }),
    configHash: agentConfigHash(agent),
    runnerKind: agent.runner.kind,
    provider: agent.runner.kind === 'kimi-code' ? 'managed:kimi-code' : agent.runner.provider,
    model: agent.runner.model,
    ...(harnessSha256 === undefined ? {} : { harnessSha256 }),
  }
}

function agentRuntimeIdentity(agent: BusinessAgentConfig): Pick<AgentSummary, 'runnerKind' | 'executionKernel' | 'provider' | 'model' | 'billingSource' | 'networkSource'> {
  if (agent.runner.kind === 'kimi-code') {
    return {
      runnerKind: 'kimi-code',
      executionKernel: 'Kimi Code CLI',
      provider: 'managed:kimi-code',
      model: agent.runner.model,
      billingSource: 'Kimi Code Token Plan',
      networkSource: 'Aibaji 业务日志 MCP（外部联网关闭）',
    }
  }
  return {
    runnerKind: 'dsh-sdk',
    executionKernel: 'DeepSeek Harness SDK',
    provider: agent.runner.provider,
    model: agent.runner.model,
    billingSource: agent.runner.provider,
    networkSource: 'Cordis tool plugins',
  }
}

export interface SubmitTaskInput {
  agentId: string
  prompt?: string
  query?: LogQuery
  data?: unknown
  source?: 'console' | 'a2a' | 'benchmark'
  requestId?: string
  principalId?: string
  contextId?: string
  message?: unknown
  benchmarkRunId?: string
  benchmarkCaseId?: string
}

export class AgentPlatformController {
  readonly configPath: string
  readonly config: AgentPlatformConfig
  private readonly store: PlatformStore
  private readonly audit: AuditLog
  private readonly runner: AgentRunner
  private readonly agents: Map<string, BusinessAgentConfig>
  private readonly queues = new Map<string, string[]>()
  private readonly runtime = new Map<string, AgentSummary['runtime']>()
  private readonly runtimeErrors = new Map<string, string>()
  private readonly taskWaiters = new Map<string, Array<(task: PlatformTask) => void>>()
  private readonly requestIds = new Map<string, string>()
  private readonly pendingRequestTasks = new Map<string, Promise<PlatformTask>>()
  private readonly desiredState = new Map<string, 'running' | 'stopped'>()
  private readonly startPromises = new Map<string, Promise<void>>()
  private readonly draining = new Set<string>()
  private readonly activeAborts = new Map<string, AbortController>()
  private closed = false

  private constructor(configPath: string, config: AgentPlatformConfig, runner: AgentRunner) {
    this.configPath = configPath
    this.config = config
    this.runner = runner
    this.store = new PlatformStore(config.stateDir)
    this.audit = new AuditLog(join(config.stateDir, 'audit.jsonl'))
    this.agents = new Map(config.agents.map(agent => [agent.id, agent]))
    for (const agent of config.agents) {
      this.queues.set(agent.id, [])
      this.runtime.set(agent.id, 'stopped')
      this.desiredState.set(agent.id, agent.runner.autostart ? 'running' : 'stopped')
    }
  }

  static async create(configPath: string, runner: AgentRunner = new PlatformAgentRunner()): Promise<AgentPlatformController> {
    const config = await loadAgentPlatformConfig(configPath)
    const controller = new AgentPlatformController(configPath, config, runner)
    await controller.initialize()
    return controller
  }

  private async initialize(): Promise<void> {
    await this.store.initialize(this.config.agents.map(agent => agent.id))
    await this.audit.initialize()
    if (!this.audit.isValid()) throw new Error('audit chain verification failed')
    for (const task of this.store.listTasks(Number.MAX_SAFE_INTEGER).reverse()) {
      if (task.requestId !== undefined) this.requestIds.set(this.requestScope(task.agentId, task.principalId ?? task.source, task.requestId), task.id)
      if (task.status === 'running') {
        const interruptedAt = now()
        const recovered = { ...task, status: 'interrupted' as const, statusHistory: [...(task.statusHistory ?? [{ status: task.status, at: task.updatedAt }]), { status: 'interrupted' as const, at: interruptedAt }], updatedAt: interruptedAt, finishedAt: interruptedAt, error: 'host restarted while task was running' }
        await this.store.saveTask(recovered)
        await this.audit.append('task.interrupted', 'platform', task.id, { agentId: task.agentId, reason: 'host-restart' })
      } else if (task.status === 'queued' && task.benchmarkRunId !== undefined) {
        const interruptedAt = now()
        const recovered = { ...task, status: 'interrupted' as const, statusHistory: [...(task.statusHistory ?? [{ status: task.status, at: task.updatedAt }]), { status: 'interrupted' as const, at: interruptedAt }], updatedAt: interruptedAt, finishedAt: interruptedAt, error: 'host restarted while benchmark was running' }
        await this.store.saveTask(recovered)
        await this.audit.append('task.interrupted', 'platform', task.id, { agentId: task.agentId, reason: 'benchmark-host-restart' })
      } else if (task.status === 'queued') {
        this.queues.get(task.agentId)?.push(task.id)
      }
    }
    for (const run of this.store.listBenchmarkRuns(Number.MAX_SAFE_INTEGER)) {
      if (run.status === 'running' || run.status === 'queued') {
        const recovered = { ...run, status: 'interrupted' as const, updatedAt: now(), finishedAt: now(), error: 'host restarted while benchmark was running' }
        await this.store.saveBenchmarkRun(recovered)
      }
    }
    await this.audit.append('platform.started', 'platform', 'agent-platform', {
      configPath: this.configPath,
      agents: this.config.agents.map(agent => ({ id: agent.id, configHash: agentConfigHash(agent) })),
    })
    for (const agent of this.config.agents) {
      if (agent.enabled && agent.runner.autostart) void this.startAgent(agent.id, 'platform')
    }
  }

  private agent(id: string): BusinessAgentConfig {
    const agent = this.agents.get(id)
    if (agent === undefined) throw new TypeError('unknown agent: ' + id)
    if (!agent.enabled) throw new TypeError('agent is disabled: ' + id)
    return agent
  }

  async startAgent(id: string, actor = 'console'): Promise<void> {
    const agent = this.agent(id)
    this.desiredState.set(id, 'running')
    const state = this.runtime.get(id)
    if (state === 'ready' || state === 'busy') return void this.drain(id)
    const existing = this.startPromises.get(id)
    if (existing !== undefined) return await existing
    const starting = (async () => {
      this.runtime.set(id, 'starting')
      this.runtimeErrors.delete(id)
      try {
        await this.runner.start(agent)
        if (this.desiredState.get(id) !== 'running') return
        this.runtime.set(id, 'ready')
        await this.audit.append('agent.started', actor, id, { configHash: agentConfigHash(agent) })
        void this.drain(id)
      } catch (error: unknown) {
        this.runtime.set(id, 'failed')
        this.runtimeErrors.set(id, message(error))
        await this.audit.append('agent.start-failed', 'platform', id, { errorCode: 'agent-start-failed', detailHash: createHash('sha256').update(message(error)).digest('hex') })
        throw error
      } finally {
        this.startPromises.delete(id)
      }
    })()
    this.startPromises.set(id, starting)
    return await starting
  }

  async stopAgent(id: string): Promise<void> {
    this.agent(id)
    this.desiredState.set(id, 'stopped')
    this.activeAborts.get(id)?.abort()
    await this.runner.stop(id)
    this.runtime.set(id, 'stopped')
    await this.audit.append('agent.stopped', 'console', id, {})
  }

  async submit(input: SubmitTaskInput): Promise<PlatformTask> {
    const agent = this.agent(input.agentId)
    const source = input.source ?? 'console'
    const principalId = input.principalId ?? source
    const activeRelease = this.store.getActiveRelease(agent.id)
    const structured = input.data === undefined
      ? input.query === undefined ? undefined : parseTaskInput('log-query', input.query)
      : parseTaskInput(agent.taskKind, input.data)
    if (input.query !== undefined && agent.taskKind !== 'log-query') throw new TypeError('query input is only supported by log-query Agents')
    if (activeRelease !== undefined && (activeRelease.environment === 'dev' || activeRelease.environment === 'eval') && structured?.environment === 'production') {
      throw new TypeError(`delivery environment ${activeRelease.environment} cannot submit production-data tasks`)
    }
    const prompt = structured === undefined ? input.prompt : buildTaskPrompt(agent, structured)
    if (typeof prompt !== 'string' || prompt.trim().length === 0 || prompt.length > 20_000) throw new TypeError('prompt must contain 1 to 20000 characters')
    if (source === 'a2a' && structured === undefined) throw new TypeError('A2A tasks require structured data')
    const requestFingerprint = createHash('sha256').update(JSON.stringify({
      agentId: agent.id,
      taskKind: agent.taskKind,
      structured,
      prompt,
      releaseId: activeRelease?.id,
      releaseManifestSha256: activeRelease?.manifestSha256,
    })).digest('hex')
    const scope = input.requestId === undefined ? undefined : this.requestScope(agent.id, principalId, input.requestId)
    if (input.requestId !== undefined) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.requestId)) throw new TypeError('requestId is invalid')
      const existingId = this.requestIds.get(scope as string)
      const existing = existingId === undefined ? this.store.getTaskByRequest(input.agentId, principalId, input.requestId) : this.store.getTask(existingId)
      if (existing !== undefined) {
        if (existing.requestFingerprint !== undefined && existing.requestFingerprint !== requestFingerprint) throw new TypeError('requestId was already used with different input')
        return existing
      }
      const pending = this.pendingRequestTasks.get(scope as string)
      if (pending !== undefined) {
        const task = await pending
        if (task.requestFingerprint !== requestFingerprint) throw new TypeError('requestId was already used with different input')
        return task
      }
    }
    const createdAt = now()
    const task: PlatformTask = {
      id: randomUUID(),
      agentId: agent.id,
      source,
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      principalId,
      requestFingerprint,
      taskKind: agent.taskKind,
      ...(structured === undefined ? {} : { input: structured }),
      ...(input.contextId === undefined ? {} : { a2aContextId: input.contextId }),
      ...(input.message === undefined ? {} : { a2aMessage: input.message }),
      ...(agent.taskKind === 'log-query' && structured !== undefined
        ? { query: parseLogQuery(structured) }
        : {}),
      prompt,
      status: 'queued',
      statusHistory: [{ status: 'queued', at: createdAt }],
      createdAt,
      updatedAt: createdAt,
      ...(input.benchmarkRunId === undefined ? {} : { benchmarkRunId: input.benchmarkRunId }),
      ...(input.benchmarkCaseId === undefined ? {} : { benchmarkCaseId: input.benchmarkCaseId }),
      ...(activeRelease === undefined ? {} : {
        releaseId: activeRelease.id,
        releaseManifestSha256: activeRelease.manifestSha256,
        deliveryEnvironment: activeRelease.environment,
      }),
    }
    const persist = (async (): Promise<PlatformTask> => {
      await this.store.saveTask(task)
      await this.audit.append('task.queued', task.source, task.id, {
        agentId: task.agentId,
        promptHash: createHash('sha256').update(task.prompt).digest('hex'),
        requestIdHash: task.requestId === undefined ? null : createHash('sha256').update(task.requestId).digest('hex'),
        configHash: agentConfigHash(agent),
        ...(task.releaseId === undefined ? {} : {
          releaseId: task.releaseId,
          releaseManifestSha256: task.releaseManifestSha256,
          deliveryEnvironment: task.deliveryEnvironment,
        }),
      })
      this.queues.get(agent.id)?.push(task.id)
      if (this.desiredState.get(agent.id) === 'running') void this.startAgent(agent.id, task.source)
      return task
    })()
    if (scope !== undefined) this.pendingRequestTasks.set(scope, persist)
    try {
      const saved = await persist
      if (scope !== undefined) this.requestIds.set(scope, task.id)
      return saved
    } finally {
      if (scope !== undefined) this.pendingRequestTasks.delete(scope)
    }
  }

  private requestScope(agentId: string, principalId: string, requestId: string): string {
    return `${principalId}\u0000${agentId}\u0000${requestId}`
  }

  private async drain(agentId: string): Promise<void> {
    if (this.draining.has(agentId)) return
    const state = this.runtime.get(agentId)
    if (state !== 'ready' || this.desiredState.get(agentId) !== 'running' || this.closed) return
    this.draining.add(agentId)
    const queue = this.queues.get(agentId)
    const taskId = queue?.shift()
    if (taskId === undefined) { this.draining.delete(agentId); return }
    const agent = this.agent(agentId)
    const stored = this.store.getTask(taskId)
    if (stored === undefined || stored.status !== 'queued') {
      this.draining.delete(agentId)
      void this.drain(agentId)
      return
    }
    const startedAt = now()
    const task: PlatformTask = { ...stored, status: 'running', statusHistory: [...(stored.statusHistory ?? [{ status: stored.status, at: stored.updatedAt }]), { status: 'running', at: startedAt }], startedAt, updatedAt: startedAt }
    this.runtime.set(agentId, 'busy')
    const abort = new AbortController()
    this.activeAborts.set(agentId, abort)
    try {
      await this.store.saveTask(task)
      await this.audit.append('task.started', 'platform', task.id, { agentId, configHash: agentConfigHash(agent) })
      const result = await runDeterministicTask(agent, task, abort.signal) ?? await this.runner.run(agent, task.prompt, task.id, abort.signal)
      if (abort.signal.aborted) throw new Error('task canceled')
      const finishedAt = now()
      const final: PlatformTask = {
        ...task,
        status: 'succeeded',
        statusHistory: [...(task.statusHistory ?? []), { status: 'succeeded', at: finishedAt }],
        updatedAt: finishedAt,
        finishedAt,
        durationMs: new Date(finishedAt).getTime() - new Date(startedAt).getTime(),
        ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
        finalResponse: result.finalResponse,
        evidence: {
          sha256: createHash('sha256').update(result.finalResponse).digest('hex'),
          eventCount: result.eventCount,
          notificationCount: result.notificationCount,
          ...(result.executionMode === undefined ? {} : { executionMode: result.executionMode }),
          ...(result.modelInvoked === undefined ? {} : { modelInvoked: result.modelInvoked }),
          ...(result.toolCallCount === undefined ? {} : { toolCallCount: result.toolCallCount }),
          ...(result.evidenceBundle === undefined ? {} : { bundleId: result.evidenceBundle.bundleId, bundleSha256: result.evidenceBundle.resultHash }),
          ...(task.releaseId === undefined ? {} : {
            releaseId: task.releaseId,
            releaseManifestSha256: task.releaseManifestSha256,
            deliveryEnvironment: task.deliveryEnvironment,
          }),
        },
      }
      await this.store.saveTask(final)
      await this.audit.append('task.succeeded', 'platform', task.id, { agentId, durationMs: final.durationMs, evidence: final.evidence })
      this.resolveTask(final)
      this.runtime.set(agentId, 'ready')
      this.runtimeErrors.delete(agentId)
    } catch (error: unknown) {
      const finishedAt = now()
      const canceled = abort.signal.aborted
      const final: PlatformTask = {
        ...task,
        status: canceled ? 'canceled' : 'failed',
        statusHistory: [...(task.statusHistory ?? []), { status: canceled ? 'canceled' : 'failed', at: finishedAt }],
        updatedAt: finishedAt,
        finishedAt,
        durationMs: new Date(finishedAt).getTime() - new Date(startedAt).getTime(),
        error: canceled ? 'task canceled' : message(error),
        ...(canceled ? { cancelRequestedAt: task.cancelRequestedAt ?? finishedAt } : {}),
      }
      await this.store.saveTask(final)
      await this.audit.append(canceled ? 'task.canceled' : 'task.failed', 'platform', task.id, { agentId, durationMs: final.durationMs, errorCode: canceled ? 'task-canceled' : 'task-failed', detailHash: createHash('sha256').update(final.error as string).digest('hex') })
      this.resolveTask(final)
      this.runtime.set(agentId, this.desiredState.get(agentId) === 'running' ? (canceled ? 'ready' : 'failed') : 'stopped')
      if (!canceled) this.runtimeErrors.set(agentId, final.error as string)
    } finally {
      this.activeAborts.delete(agentId)
      this.draining.delete(agentId)
      if (this.desiredState.get(agentId) === 'running') void this.drain(agentId)
    }
  }

  async cancelTask(id: string, actor = 'console'): Promise<PlatformTask> {
    const task = this.store.getTask(id)
    if (task === undefined) throw new TypeError('unknown task: ' + id)
    if (task.status !== 'queued' && task.status !== 'running') throw new TypeError('task is not cancelable')
    const requestedAt = now()
    if (task.status === 'queued') {
      const queue = this.queues.get(task.agentId)
      if (queue !== undefined) this.queues.set(task.agentId, queue.filter(taskId => taskId !== id))
      const canceled: PlatformTask = { ...task, status: 'canceled', statusHistory: [...(task.statusHistory ?? [{ status: task.status, at: task.updatedAt }]), { status: 'canceled', at: requestedAt }], cancelRequestedAt: requestedAt, updatedAt: requestedAt, finishedAt: requestedAt, error: 'task canceled' }
      await this.store.saveTask(canceled)
      await this.audit.append('task.canceled', actor, id, { agentId: task.agentId, reason: 'queued-cancel' })
      this.resolveTask(canceled)
      return canceled
    }
    this.activeAborts.get(task.agentId)?.abort()
    await this.runner.stop(task.agentId)
    const settled = await this.waitForTask(id)
    return settled
  }

  private resolveTask(task: PlatformTask): void {
    const waiters = this.taskWaiters.get(task.id) ?? []
    this.taskWaiters.delete(task.id)
    for (const resolve of waiters) resolve(task)
  }

  private waitForTask(id: string): Promise<PlatformTask> {
    const task = this.store.getTask(id)
    if (task === undefined) throw new TypeError('unknown task: ' + id)
    if (task.status !== 'queued' && task.status !== 'running') return Promise.resolve(task)
    return new Promise(resolve => this.taskWaiters.set(id, [...(this.taskWaiters.get(id) ?? []), resolve]))
  }

  async runBenchmark(agentId: string): Promise<BenchmarkRun> {
    const agent = this.agent(agentId)
    const suite = await loadBenchmarkSuite(agent.benchmarkPath)
    if (suite.agentId !== agentId) throw new TypeError('benchmark agentId does not match agent config')
    const identity = await benchmarkIdentity(agent, suite)
    const activeRelease = this.store.getActiveRelease(agentId)
    const createdAt = now()
    const run: BenchmarkRun = {
      id: randomUUID(),
      agentId,
      suiteName: suite.name,
      ...identity,
      ...(activeRelease === undefined ? {} : { releaseId: activeRelease.id, releaseManifestSha256: activeRelease.manifestSha256 }),
      status: 'queued',
      createdAt,
      updatedAt: createdAt,
      cases: suite.cases.map(item => ({ caseId: item.id, name: item.name, status: 'pending', assertions: [] })),
      summary: { total: suite.cases.length, passed: 0, failed: 0, errors: 0 },
      review: { status: 'pending' },
    }
    await this.store.saveBenchmarkRun(run)
    await this.audit.append('benchmark.queued', 'console', run.id, { agentId, suiteName: suite.name, caseCount: suite.cases.length })
    void this.executeBenchmark(run, suite.cases)
    return run
  }

  private async executeBenchmark(run: BenchmarkRun, cases: Awaited<ReturnType<typeof loadBenchmarkSuite>>['cases']): Promise<void> {
    let current: BenchmarkRun = { ...run, status: 'running', updatedAt: now() }
    await this.store.saveBenchmarkRun(current)
    await this.audit.append('benchmark.started', 'platform', run.id, { agentId: run.agentId })
    try {
      for (let index = 0; index < cases.length; index++) {
        const benchmarkCase = cases[index]
        if (benchmarkCase === undefined) continue
        const queued = await this.submit({
          agentId: run.agentId,
          ...(benchmarkCase.input === undefined ? { prompt: benchmarkCase.prompt } : { data: benchmarkCase.input }),
          source: 'benchmark',
          benchmarkRunId: run.id,
          benchmarkCaseId: benchmarkCase.id,
        })
        const task = await this.waitForTask(queued.id)
        const results = task.status === 'succeeded' ? evaluateTask(task, benchmarkCase.assertions) : []
        const status = task.status !== 'succeeded' ? 'error' as const : results.every(result => result.passed) ? 'passed' as const : 'failed' as const
        const nextCases = current.cases.map((item, itemIndex) => itemIndex === index ? {
          ...item,
          taskId: task.id,
          status,
          assertions: results,
          ...(task.error === undefined ? {} : { error: task.error }),
        } : item)
        current = {
          ...current,
          updatedAt: now(),
          cases: nextCases,
          summary: {
            total: nextCases.length,
            passed: nextCases.filter(item => item.status === 'passed').length,
            failed: nextCases.filter(item => item.status === 'failed').length,
            errors: nextCases.filter(item => item.status === 'error').length,
          },
        }
        await this.store.saveBenchmarkRun(current)
      }
      const finishedAt = now()
      current = { ...current, status: 'completed', updatedAt: finishedAt, finishedAt }
      await this.store.saveBenchmarkRun(current)
      await this.audit.append('benchmark.completed', 'platform', run.id, { agentId: run.agentId, summary: current.summary })
    } catch (error: unknown) {
      const finishedAt = now()
      current = { ...current, status: 'failed', updatedAt: finishedAt, finishedAt, error: message(error) }
      await this.store.saveBenchmarkRun(current)
      await this.audit.append('benchmark.failed', 'platform', run.id, { agentId: run.agentId, error: current.error })
    }
  }

  async reviewBenchmark(runId: string, decision: 'accepted' | 'rejected', note?: string): Promise<BenchmarkRun> {
    const run = this.store.getBenchmarkRun(runId)
    if (run === undefined) throw new TypeError('unknown benchmark run: ' + runId)
    if (run.status !== 'completed') throw new TypeError('benchmark run is not completed')
    const reviewedAt = now()
    const reviewed: BenchmarkRun = {
      ...run,
      updatedAt: reviewedAt,
      review: { status: decision, reviewedAt, ...(note === undefined || note.length === 0 ? {} : { note }) },
    }
    await this.store.saveBenchmarkRun(reviewed)
    await this.audit.append('benchmark.reviewed', 'console', runId, { decision, noteHash: note === undefined ? null : createHash('sha256').update(note).digest('hex') })
    return reviewed
  }

  async createRelease(agentId: string, version: string, sourceRevision: string, actor = 'console'): Promise<AgentReleaseManifest> {
    const agent = this.agent(agentId)
    if (this.store.listReleases(Number.MAX_SAFE_INTEGER, agentId).some(item => item.version === version)) throw new TypeError(`release version already exists for ${agentId}: ${version}`)
    const release = await createReleaseManifest(agent, { version, sourceRevision, actor })
    const supersededAt = now()
    for (const existing of this.store.listReleases(Number.MAX_SAFE_INTEGER, agentId).filter(item => item.active)) {
      const superseded = sealReleaseManifest({
        ...existing,
        active: false,
        updatedAt: supersededAt,
        transitions: [...existing.transitions, { at: supersededAt, actor, action: 'superseded', fromEnvironment: existing.environment, toEnvironment: existing.environment }],
      })
      await this.store.saveRelease(superseded)
      await this.audit.append('release.superseded', actor, existing.id, { replacementId: release.id, manifestSha256: superseded.manifestSha256 })
    }
    await this.store.saveRelease(release)
    await this.audit.append('release.created', actor, release.id, {
      agentId,
      version,
      environment: release.environment,
      manifestSha256: release.manifestSha256,
      configSha256: release.identity.configSha256,
      artifactSha256: Object.fromEntries(release.artifacts.map(item => [item.kind, item.sha256])),
    })
    return release
  }

  async recordReleaseVerification(id: string, input: { kind: ReleaseVerificationKind; status: 'passed' | 'failed'; evidenceSha256: string; command?: string; note?: string }, actor = 'console'): Promise<AgentReleaseManifest> {
    const release = this.store.getRelease(id)
    if (release === undefined) throw new TypeError('unknown release: ' + id)
    const updated = recordReleaseVerificationManifest(release, { ...input, recordedBy: actor })
    await this.store.saveRelease(updated)
    await this.audit.append('release.verification-recorded', actor, id, {
      kind: input.kind,
      status: input.status,
      evidenceSha256: input.evidenceSha256,
      manifestSha256: updated.manifestSha256,
      noteHash: input.note === undefined ? null : createHash('sha256').update(input.note).digest('hex'),
    })
    return updated
  }

  private releaseGateContext(release: AgentReleaseManifest): Parameters<typeof promoteReleaseManifest>[3] {
    const benchmark = release.benchmarkRunId === undefined ? undefined : this.store.getBenchmarkRun(release.benchmarkRunId)
    const probe = release.probeTaskId === undefined ? undefined : this.store.getTask(release.probeTaskId)
    return {
      auditValid: this.audit.isValid(),
      ...(benchmark === undefined ? {} : { benchmark }),
      ...(probe === undefined ? {} : { probe }),
    }
  }

  async promoteRelease(id: string, input: { environment: DeliveryEnvironment; benchmarkRunId?: string; probeTaskId?: string; note?: string }, actor = 'console'): Promise<AgentReleaseManifest> {
    const current = this.store.getRelease(id)
    if (current === undefined) throw new TypeError('unknown release: ' + id)
    const referenced = sealReleaseManifest({
      ...current,
      ...(input.benchmarkRunId === undefined ? {} : { benchmarkRunId: input.benchmarkRunId }),
      ...(input.probeTaskId === undefined ? {} : { probeTaskId: input.probeTaskId }),
    })
    const result = promoteReleaseManifest(referenced, input.environment, actor, this.releaseGateContext(referenced), input.note)
    await this.store.saveRelease(result.release)
    await this.audit.append(result.missing.length === 0 ? 'release.promoted' : 'release.promotion-rejected', actor, id, {
      fromEnvironment: current.environment,
      toEnvironment: input.environment,
      missingGateIds: result.missing.map(item => item.id),
      gateSnapshotSha256: createHash('sha256').update(JSON.stringify(result.release.gates)).digest('hex'),
      manifestSha256: result.release.manifestSha256,
    })
    if (result.missing.length > 0) throw new TypeError(`promotion to ${input.environment} blocked by gates: ${result.missing.map(item => item.id).join(', ')}`)
    return result.release
  }

  async freezeRelease(id: string, reason: string, actor = 'console'): Promise<AgentReleaseManifest> {
    const release = this.store.getRelease(id)
    if (release === undefined) throw new TypeError('unknown release: ' + id)
    const frozen = freezeReleaseManifest(release, actor, reason)
    await this.store.saveRelease(frozen)
    await this.audit.append('release.frozen', actor, id, { environment: frozen.environment, reasonHash: createHash('sha256').update(reason).digest('hex'), manifestSha256: frozen.manifestSha256 })
    return frozen
  }

  async rollbackRelease(id: string, reason: string, actor = 'console'): Promise<AgentReleaseManifest> {
    const release = this.store.getRelease(id)
    if (release === undefined) throw new TypeError('unknown release: ' + id)
    const rolledBack = rollbackReleaseManifest(release, actor, reason)
    await this.store.saveRelease(rolledBack)
    await this.audit.append('release.rolled-back', actor, id, { fromEnvironment: release.environment, toEnvironment: rolledBack.environment, reasonHash: createHash('sha256').update(reason).digest('hex'), manifestSha256: rolledBack.manifestSha256 })
    return rolledBack
  }

  getRelease(id: string): AgentReleaseManifest | undefined {
    return this.store.getRelease(id)
  }

  listReleases(limit = 50, agentId?: string): AgentReleaseManifest[] {
    return this.store.listReleases(limit, agentId)
  }

  snapshot(): PlatformSnapshot {
    const allTasks = this.store.listTasks(Number.MAX_SAFE_INTEGER)
    const tasks = allTasks.slice(0, 100)
    return {
      enabled: true,
      generatedAt: now(),
      configPath: this.configPath,
      auditValid: this.audit.isValid(),
      agents: this.config.agents.map(agent => ({
        id: agent.id,
        name: agent.name,
        ...(agent.description === undefined ? {} : { description: agent.description }),
        enabled: agent.enabled,
        runtime: this.runtime.get(agent.id) ?? 'stopped',
        ...agentRuntimeIdentity(agent),
        permissionMode: agent.permissions.mode,
        externalNetwork: agent.permissions.externalNetwork,
        taskKind: agent.taskKind,
        executionMode: agent.executionMode,
        skills: agent.skills,
        inputModes: agent.inputModes,
        outputModes: agent.outputModes,
        configHash: agentConfigHash(agent),
        queuedTasks: allTasks.filter(task => task.agentId === agent.id && task.status === 'queued').length,
        runningTasks: allTasks.filter(task => task.agentId === agent.id && task.status === 'running').length,
        ...(this.runtimeErrors.get(agent.id) === undefined ? {} : { lastError: this.runtimeErrors.get(agent.id) as string }),
      })),
      tasks,
      benchmarkRuns: this.store.listBenchmarkRuns(50),
      audit: this.audit.recent(100),
      delivery: {
        policyVersion: DELIVERY_POLICY_VERSION,
        environments: DELIVERY_ENVIRONMENTS,
        releases: this.store.listReleases(50),
      },
    }
  }

  async close(): Promise<void> {
    this.closed = true
    for (const agent of this.config.agents) this.desiredState.set(agent.id, 'stopped')
    for (const abort of this.activeAborts.values()) abort.abort()
    await this.runner.close()
    await this.audit.append('platform.stopped', 'platform', 'agent-platform', {})
  }

  getTask(id: string): PlatformTask | undefined {
    return this.store.getTask(id)
  }

  getTaskByRequestId(requestId: string): PlatformTask | undefined {
    return this.store.getTaskByRequestId(requestId)
  }

  listTasks(limit = 100, filters: { agentId?: string; source?: PlatformTask['source']; principalId?: string } = {}): PlatformTask[] {
    return this.store.listTasks(limit, filters)
  }
}

export interface PlatformService {
  snapshot(): Promise<PlatformSnapshot>
  startAgent(agentId: string): Promise<void>
  stopAgent(agentId: string): Promise<void>
  submit(input: SubmitTaskInput): Promise<PlatformTask>
  getTask(id: string): Promise<PlatformTask | undefined>
  getTaskByRequestId(requestId: string): Promise<PlatformTask | undefined>
  listTasks(limit?: number, filters?: { agentId?: string; source?: PlatformTask['source']; principalId?: string }): Promise<PlatformTask[]>
  cancelTask(id: string, actor?: string): Promise<PlatformTask>
  runBenchmark(agentId: string): Promise<BenchmarkRun>
  reviewBenchmark(runId: string, decision: 'accepted' | 'rejected', note?: string): Promise<BenchmarkRun>
  createRelease(agentId: string, version: string, sourceRevision: string, actor?: string): Promise<AgentReleaseManifest>
  recordReleaseVerification(id: string, input: { kind: ReleaseVerificationKind; status: 'passed' | 'failed'; evidenceSha256: string; command?: string; note?: string }, actor?: string): Promise<AgentReleaseManifest>
  promoteRelease(id: string, input: { environment: DeliveryEnvironment; benchmarkRunId?: string; probeTaskId?: string; note?: string }, actor?: string): Promise<AgentReleaseManifest>
  freezeRelease(id: string, reason: string, actor?: string): Promise<AgentReleaseManifest>
  rollbackRelease(id: string, reason: string, actor?: string): Promise<AgentReleaseManifest>
  getRelease(id: string): Promise<AgentReleaseManifest | undefined>
  listReleases(limit?: number, agentId?: string): Promise<AgentReleaseManifest[]>
  close(): Promise<void>
}

export function createPlatformService(configPath: string | undefined, runner?: AgentRunner): PlatformService {
  let controller: Promise<AgentPlatformController> | undefined
  const get = (): Promise<AgentPlatformController> => {
    if (configPath === undefined) throw new TypeError('agent platform is not configured')
    controller ??= AgentPlatformController.create(configPath, runner)
    return controller
  }
  return {
    async snapshot() {
      if (configPath === undefined) return { enabled: false, generatedAt: now(), auditValid: true, agents: [], tasks: [], benchmarkRuns: [], audit: [] }
      try {
        return (await get()).snapshot()
      } catch (error: unknown) {
        return { enabled: true, generatedAt: now(), configPath, configError: message(error), auditValid: false, agents: [], tasks: [], benchmarkRuns: [], audit: [] }
      }
    },
    async startAgent(agentId) { await (await get()).startAgent(agentId) },
    async stopAgent(agentId) { await (await get()).stopAgent(agentId) },
    async submit(input) { return await (await get()).submit(input) },
    async getTask(id) { return (await get()).getTask(id) },
    async getTaskByRequestId(requestId) { return (await get()).getTaskByRequestId(requestId) },
    async listTasks(limit, filters) { return (await get()).listTasks(limit, filters) },
    async cancelTask(id, actor) { return await (await get()).cancelTask(id, actor) },
    async runBenchmark(agentId) { return await (await get()).runBenchmark(agentId) },
    async reviewBenchmark(runId, decision, note) { return await (await get()).reviewBenchmark(runId, decision, note) },
    async createRelease(agentId, version, sourceRevision, actor) { return await (await get()).createRelease(agentId, version, sourceRevision, actor) },
    async recordReleaseVerification(id, input, actor) { return await (await get()).recordReleaseVerification(id, input, actor) },
    async promoteRelease(id, input, actor) { return await (await get()).promoteRelease(id, input, actor) },
    async freezeRelease(id, reason, actor) { return await (await get()).freezeRelease(id, reason, actor) },
    async rollbackRelease(id, reason, actor) { return await (await get()).rollbackRelease(id, reason, actor) },
    async getRelease(id) { return (await get()).getRelease(id) },
    async listReleases(limit, agentId) { return (await get()).listReleases(limit, agentId) },
    async close() { if (controller !== undefined) await (await controller).close() },
  }
}
