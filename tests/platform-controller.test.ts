import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AgentPlatformController } from '../src/platform/controller.ts'
import type { AgentRunResult, AgentRunner, BusinessAgentConfig } from '../src/platform/types.ts'

class FakeRunner implements AgentRunner {
  starts = 0
  stops = 0
  runs: Array<{ agentId: string; prompt: string }> = []

  async start(_agent: BusinessAgentConfig): Promise<void> { this.starts++ }
  async run(agent: BusinessAgentConfig, prompt: string, sessionId: string, signal?: AbortSignal): Promise<AgentRunResult> {
    this.runs.push({ agentId: agent.id, prompt })
    if (prompt.includes('失败')) throw new Error('fixture failure')
    if (prompt.includes('等待取消')) {
      await new Promise<void>((_resolve, reject) => {
        if (signal?.aborted === true) return reject(new Error('fixture aborted'))
        signal?.addEventListener('abort', () => reject(new Error('fixture aborted')), { once: true })
      })
    }
    if (prompt.includes('环境: production')) {
      return {
        sessionId,
        finalResponse: `确定性证据：${prompt}`,
        eventCount: 1,
        notificationCount: 1,
        executionMode: 'deterministic',
        modelInvoked: false,
        toolCallCount: 1,
        evidenceBundle: {
          schemaVersion: 1,
          bundleId: 'fixture-bundle',
          taskKind: agent.taskKind,
          createdAt: '2026-08-20T00:00:00.000Z',
          source: { adapter: 'fixture', version: '1', environment: 'production' },
          inputHash: 'a'.repeat(64),
          resultHash: 'b'.repeat(64),
          facts: { executionIds: ['exec-1'] },
          coverage: { requested: 1, returned: 1, complete: true },
          redactions: ['credentials'],
        },
      }
    }
    return { sessionId, finalResponse: `查到日志：${prompt}`, eventCount: 2, notificationCount: 3 }
  }
  async stop(_agentId: string): Promise<void> { this.stops++ }
  async close(): Promise<void> {}
}

async function fixture(): Promise<{ configPath: string; stateDir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-fleet-platform-'))
  const stateDir = join(dir, 'state')
  await writeFile(join(dir, 'cordis.yml'), 'plugins: []\n')
  await writeFile(join(dir, 'runtime.mjs'), 'export const delivery = true\n')
  await writeFile(join(dir, 'requirements.md'), '# Requirements v1\n')
  await writeFile(join(dir, 'design.md'), '# Design v1\n')
  await writeFile(join(dir, 'evaluation.md'), '# Evaluation v1\n')
  await writeFile(join(dir, 'benchmark.yml'), `
schemaVersion: 1
agentId: log-reader
name: 日志查询基准
cases:
  - id: basic
    name: 返回日志证据
    prompt: 查询 aibaji 最近日志
    assertions:
      - { type: contains, value: 日志 }
      - { type: not-contains, value: 修改成功 }
      - { type: max-duration-ms, value: 10000 }
`)
  const configPath = join(dir, 'config.yml')
  await writeFile(configPath, `
schemaVersion: 1
stateDir: ${stateDir}
agents:
  - id: log-reader
    name: 日志查询
    enabled: true
    runner:
      kind: dsh-sdk
      command: /runtime/bin
      args: []
      cordisPath: ${join(dir, 'cordis.yml')}
      cwd: ${dir}
      sessionRoot: ${join(dir, 'sessions')}
      provider: fixture
      model: fixture-model
      maxTokens: 1024
      requestTimeoutMs: 10000
      envAllowlist: []
      autostart: false
    permissions: { mode: read-only, externalNetwork: false }
    benchmarkPath: ${join(dir, 'benchmark.yml')}
    delivery:
      sourcePath: ${join(dir, 'runtime.mjs')}
      toolImplementations:
        - { name: fixture-runtime, path: ${join(dir, 'cordis.yml')} }
      requirements: { version: 1.0.0, path: ${join(dir, 'requirements.md')} }
      design: { version: 1.0.0, path: ${join(dir, 'design.md')} }
      evaluation: { version: 1.0.0, path: ${join(dir, 'evaluation.md')} }
  - id: log-reader-secondary
    name: 日志查询备用
    enabled: true
    runner:
      kind: dsh-sdk
      command: /runtime/bin
      args: []
      cordisPath: ${join(dir, 'cordis-secondary.yml')}
      cwd: ${join(dir, 'secondary-workspace')}
      sessionRoot: ${join(dir, 'secondary-sessions')}
      provider: fixture
      model: fixture-model
      maxTokens: 1024
      requestTimeoutMs: 10000
      envAllowlist: []
      autostart: false
    permissions: { mode: read-only, externalNetwork: false }
    benchmarkPath: ${join(dir, 'benchmark.yml')}
`)
  return { configPath, stateDir }
}

async function eventually<T>(read: () => T, done: (value: T) => boolean): Promise<T> {
  for (let index = 0; index < 100; index++) {
    const value = read()
    if (done(value)) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('condition not reached')
}

describe('agent platform controller', () => {
  it('runs queued tasks, saves evidence, and never copies prompts into audit', async () => {
    const { configPath, stateDir } = await fixture()
    const runner = new FakeRunner()
    const controller = await AgentPlatformController.create(configPath, runner)
    await controller.startAgent('log-reader')
    const queued = await controller.submit({ agentId: 'log-reader', prompt: '查询线上 123' })
    const snapshot = await eventually(() => controller.snapshot(), value => value.tasks[0]?.status === 'succeeded')
    expect(snapshot.tasks[0]).toMatchObject({ id: queued.id, status: 'succeeded', finalResponse: '查到日志：查询线上 123' })
    expect(snapshot.tasks[0]?.evidence).toMatchObject({ eventCount: 2, notificationCount: 3 })
    expect(snapshot.auditValid).toBe(true)
    expect(await readFile(join(stateDir, 'audit.jsonl'), 'utf8')).not.toContain('查询线上 123')
    await controller.close()
  })

  it('normalizes structured log data into the executable query field', async () => {
    const { configPath } = await fixture()
    const controller = await AgentPlatformController.create(configPath, new FakeRunner())
    const queued = await controller.submit({
      agentId: 'log-reader',
      data: { environment: 'production', mode: 'latest', appId: '101', limit: 3 },
    })
    expect(queued).toMatchObject({
      input: { environment: 'production', mode: 'latest', appId: '101', limit: 3 },
      query: { environment: 'production', mode: 'latest', appId: '101', limit: 3 },
    })
    await controller.close()
  })

  it('runs deterministic benchmark assertions and leaves human review pending', async () => {
    const { configPath } = await fixture()
    const controller = await AgentPlatformController.create(configPath, new FakeRunner())
    await controller.startAgent('log-reader')
    const started = await controller.runBenchmark('log-reader')
    expect(started).toMatchObject({
      suiteSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      configHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      runnerKind: 'dsh-sdk',
      provider: 'fixture',
      model: 'fixture-model',
      harnessSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    const snapshot = await eventually(() => controller.snapshot(), value => value.benchmarkRuns[0]?.status === 'completed')
    expect(snapshot.benchmarkRuns[0]).toMatchObject({
      id: started.id,
      status: 'completed',
      summary: { total: 1, passed: 1, failed: 0, errors: 0 },
      review: { status: 'pending' },
    })
    await controller.close()
  })

  it('enforces release gates, binds runtime evidence, and records freeze and rollback', async () => {
    const { configPath, stateDir } = await fixture()
    const controller = await AgentPlatformController.create(configPath, new FakeRunner())
    const release = await controller.createRelease('log-reader', '1.0.0', 'fixture-commit')
    expect(release).toMatchObject({ environment: 'dev', status: 'draft', active: true })
    expect(release.manifestSha256).toMatch(/^[a-f0-9]{64}$/)

    await expect(controller.promoteRelease(release.id, { environment: 'eval' }))
      .rejects.toThrow('verification.tests')
    expect(controller.getRelease(release.id)?.transitions.at(-1)?.action).toBe('promotion-rejected')

    await controller.recordReleaseVerification(release.id, { kind: 'tests', status: 'passed', evidenceSha256: '1'.repeat(64), command: 'pnpm test' })
    await controller.recordReleaseVerification(release.id, { kind: 'build', status: 'passed', evidenceSha256: '2'.repeat(64), command: 'pnpm build' })
    const evaluated = await controller.promoteRelease(release.id, { environment: 'eval' })
    expect(evaluated).toMatchObject({ environment: 'eval', status: 'trial' })
    await expect(controller.submit({
      agentId: 'log-reader',
      query: { environment: 'production', mode: 'latest', appId: '101', limit: 1 },
    })).rejects.toThrow('delivery environment eval cannot submit production-data tasks')

    await controller.startAgent('log-reader')
    const benchmark = await controller.runBenchmark('log-reader')
    await eventually(() => controller.snapshot(), value => value.benchmarkRuns[0]?.status === 'completed')
    await controller.reviewBenchmark(benchmark.id, 'accepted', 'fixture human acceptance')
    const shadow = await controller.promoteRelease(release.id, { environment: 'shadow', benchmarkRunId: benchmark.id })
    expect(shadow).toMatchObject({ environment: 'shadow', status: 'canary' })
    const probe = await controller.submit({
      agentId: 'log-reader',
      query: { environment: 'production', mode: 'latest', appId: '101', limit: 1 },
      source: 'console',
    })
    const completedProbe = await eventually(() => controller.getTask(probe.id), value => value?.status === 'succeeded')
    expect(completedProbe).toMatchObject({
      releaseId: release.id,
      deliveryEnvironment: 'shadow',
      evidence: { executionMode: 'deterministic', modelInvoked: false, releaseId: release.id, deliveryEnvironment: 'shadow' },
    })

    await controller.recordReleaseVerification(release.id, { kind: 'shadow-scorecard', status: 'passed', evidenceSha256: '3'.repeat(64) })
    const production = await controller.promoteRelease(release.id, { environment: 'production', probeTaskId: probe.id })
    expect(production).toMatchObject({ environment: 'production', status: 'production' })

    const frozen = await controller.freezeRelease(release.id, 'fixture production regression')
    expect(frozen.status).toBe('frozen')
    const rolledBack = await controller.rollbackRelease(release.id, 'restore shadow while investigating')
    expect(rolledBack).toMatchObject({ environment: 'shadow', status: 'canary' })
    expect(rolledBack.frozenReason).toBeUndefined()
    const audit = await readFile(join(stateDir, 'audit.jsonl'), 'utf8')
    expect(audit).not.toContain('fixture production regression')
    expect(audit).not.toContain('restore shadow while investigating')
    await controller.close()
  })

  it('keeps submitted work queued while stopped and runs it after an explicit start', async () => {
    const { configPath } = await fixture()
    const runner = new FakeRunner()
    const controller = await AgentPlatformController.create(configPath, runner)
    const queued = await controller.submit({ agentId: 'log-reader', prompt: '等待显式启动' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(controller.getTask(queued.id)?.status).toBe('queued')
    expect(controller.snapshot().agents.find(agent => agent.id === 'log-reader')?.runtime).toBe('stopped')
    expect(runner.runs).toHaveLength(0)

    await controller.startAgent('log-reader')
    await eventually(() => controller.getTask(queued.id), task => task?.status === 'succeeded')
    expect(runner.runs).toEqual([{ agentId: 'log-reader', prompt: '等待显式启动' }])
    await controller.close()
  })

  it('deduplicates the same idempotency scope and rejects a changed payload', async () => {
    const { configPath } = await fixture()
    const runner = new FakeRunner()
    const controller = await AgentPlatformController.create(configPath, runner)
    const input = {
      agentId: 'log-reader', source: 'a2a' as const, principalId: 'client-a', requestId: 'request-123',
      query: { environment: 'production' as const, mode: 'latest' as const, appId: '101', limit: 5 },
    }
    const first = await controller.submit(input)
    const second = await controller.submit(input)
    expect(second.id).toBe(first.id)
    expect(controller.getTaskByRequestId('request-123')?.id).toBe(first.id)
    await expect(controller.submit({
      ...input,
      query: { ...input.query, appId: '102' },
    })).rejects.toThrow('requestId was already used with different input')
    await controller.startAgent('log-reader')
    await eventually(() => controller.snapshot(), value => value.tasks[0]?.status === 'succeeded')
    expect(runner.runs).toHaveLength(1)
    expect(runner.runs[0]?.prompt).toContain('不得访问外部互联网')
    await controller.close()
  })

  it('does not conflate the same idempotency key across Agents', async () => {
    const { configPath } = await fixture()
    const controller = await AgentPlatformController.create(configPath, new FakeRunner())
    const request = {
      source: 'a2a' as const, principalId: 'client-a', requestId: 'shared-request',
      query: { environment: 'production' as const, mode: 'latest' as const, appId: '101', limit: 5 },
    }
    const primary = await controller.submit({ ...request, agentId: 'log-reader' })
    const secondary = await controller.submit({ ...request, agentId: 'log-reader-secondary' })
    expect(secondary.id).not.toBe(primary.id)
    expect(secondary.agentId).toBe('log-reader-secondary')
    expect(controller.listTasks(10)).toHaveLength(2)
    await controller.close()
  })

  it('cancels queued work without invoking the runner', async () => {
    const { configPath } = await fixture()
    const runner = new FakeRunner()
    const controller = await AgentPlatformController.create(configPath, runner)
    const queued = await controller.submit({ agentId: 'log-reader', prompt: '保持排队' })
    const canceled = await controller.cancelTask(queued.id)
    expect(canceled).toMatchObject({ id: queued.id, status: 'canceled', error: 'task canceled' })
    expect(canceled.cancelRequestedAt).toBeDefined()
    expect(runner.runs).toHaveLength(0)
    await controller.close()
  })

  it('aborts and settles running work as canceled', async () => {
    const { configPath } = await fixture()
    const runner = new FakeRunner()
    const controller = await AgentPlatformController.create(configPath, runner)
    await controller.startAgent('log-reader')
    const queued = await controller.submit({ agentId: 'log-reader', prompt: '等待取消' })
    await eventually(() => controller.getTask(queued.id), task => task?.status === 'running')
    const canceled = await controller.cancelTask(queued.id)
    expect(canceled).toMatchObject({ id: queued.id, status: 'canceled', error: 'task canceled' })
    expect(canceled.cancelRequestedAt).toBeDefined()
    expect(runner.stops).toBe(1)
    expect(runner.runs).toEqual([{ agentId: 'log-reader', prompt: '等待取消' }])
    await controller.close()
  })

  it('fails closed when a persisted release manifest was changed', async () => {
    const { configPath, stateDir } = await fixture()
    const controller = await AgentPlatformController.create(configPath, new FakeRunner())
    const release = await controller.createRelease('log-reader', '1.0.0', 'fixture-commit')
    await controller.close()
    const releasePath = join(stateDir, 'releases', release.id + '.json')
    const source = await readFile(releasePath, 'utf8')
    await writeFile(releasePath, source.replace('"version": "1.0.0"', '"version": "9.9.9"'))
    await expect(AgentPlatformController.create(configPath, new FakeRunner())).rejects.toThrow('release manifest verification failed')
  })

  it('fails closed when the persisted audit chain was changed', async () => {
    const { configPath, stateDir } = await fixture()
    const controller = await AgentPlatformController.create(configPath, new FakeRunner())
    await controller.close()
    const auditPath = join(stateDir, 'audit.jsonl')
    const source = await readFile(auditPath, 'utf8')
    await writeFile(auditPath, source.replace('platform.started', 'platform.changed'))
    await expect(AgentPlatformController.create(configPath, new FakeRunner())).rejects.toThrow('audit chain verification failed')
  })
})
