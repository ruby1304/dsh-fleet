import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DELIVERY_ENVIRONMENTS,
  createReleaseManifest,
  freezeReleaseManifest,
  promoteReleaseManifest,
  recordReleaseVerification,
  rollbackReleaseManifest,
  verifyReleaseManifest,
} from '../src/platform/delivery.ts'
import type { BenchmarkRun, BusinessAgentConfig, PlatformTask } from '../src/platform/types.ts'

async function fixture(): Promise<BusinessAgentConfig> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-delivery-'))
  const paths = {
    source: join(root, 'runtime.mjs'),
    harness: join(root, 'cordis.yml'),
    requirements: join(root, 'requirements.md'),
    design: join(root, 'design.md'),
    evaluation: join(root, 'evaluation.md'),
    tool: join(root, 'tool-runtime.py'),
  }
  await Promise.all([
    writeFile(paths.source, 'export const release = 1\n'),
    writeFile(paths.harness, 'plugins: []\n'),
    writeFile(paths.requirements, '# Requirements 1.0.0\n'),
    writeFile(paths.design, '# Design 1.0.0\n'),
    writeFile(paths.evaluation, '# Evaluation 1.0.0\n'),
    writeFile(paths.tool, 'def read_logs(): pass\n'),
  ])
  return {
    id: 'log-reader',
    name: 'Log Reader',
    enabled: true,
    taskKind: 'log-query',
    skills: ['log-query'],
    inputModes: ['application/json'],
    outputModes: ['text/plain'],
    runner: {
      kind: 'dsh-sdk',
      command: '/runtime/bin',
      args: [],
      cordisPath: paths.harness,
      cwd: root,
      sessionRoot: join(root, 'sessions'),
      provider: 'fixture',
      model: 'fixture-model',
      maxTokens: 1024,
      requestTimeoutMs: 10_000,
      envAllowlist: [],
      autostart: false,
    },
    permissions: { mode: 'read-only', externalNetwork: false },
    benchmarkPath: join(root, 'benchmark.yml'),
    executionMode: 'agent',
    delivery: {
      sourcePath: paths.source,
      toolImplementations: [{ name: 'fixture-tool', path: paths.tool }],
      requirements: { version: '1.0.0', path: paths.requirements },
      design: { version: '1.0.0', path: paths.design },
      evaluation: { version: '1.0.0', path: paths.evaluation },
    },
  }
}

describe('agent delivery state machine', () => {
  it('freezes identities and only promotes after environment gates pass', async () => {
    const agent = await fixture()
    let release = await createReleaseManifest(agent, { version: '1.0.0', sourceRevision: 'fixture-commit', actor: 'test', at: '2026-08-20T00:00:00.000Z' })
    expect(verifyReleaseManifest(release)).toBe(true)
    expect(release.artifacts.map(item => item.kind)).toEqual(['requirements', 'design', 'evaluation'])
    expect(release.identity.toolImplementations).toEqual([{ name: 'fixture-tool', path: agent.delivery?.toolImplementations[0]?.path, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }])
    expect(release.gates).toEqual([])
    expect(DELIVERY_ENVIRONMENTS.map(item => [item.environment, item.dataBoundary, item.productionData, item.writes, item.externalNetwork])).toEqual([
      ['dev', 'synthetic-or-redacted', false, false, false],
      ['eval', 'test-or-frozen-fixtures', false, false, false],
      ['shadow', 'production-read-only', true, false, false],
      ['production', 'production-read-only', true, false, false],
    ])

    let attempted = promoteReleaseManifest(release, 'eval', 'test', { auditValid: true })
    expect(attempted.missing.map(item => item.id)).toEqual(['verification.tests', 'verification.build'])
    expect(attempted.release.environment).toBe('dev')

    release = recordReleaseVerification(attempted.release, { kind: 'tests', status: 'passed', evidenceSha256: '1'.repeat(64), recordedBy: 'test' })
    release = recordReleaseVerification(release, { kind: 'build', status: 'passed', evidenceSha256: '2'.repeat(64), recordedBy: 'test' })
    attempted = promoteReleaseManifest(release, 'eval', 'test', { auditValid: true })
    expect(attempted.missing).toEqual([])
    release = attempted.release
    expect(release).toMatchObject({ environment: 'eval', status: 'trial' })

    const benchmark: BenchmarkRun = {
      id: 'benchmark-1',
      agentId: agent.id,
      suiteName: 'fixture suite',
      suiteSha256: 'a'.repeat(64),
      configHash: release.identity.configSha256,
      runnerKind: release.identity.runnerKind,
      provider: release.identity.provider,
      model: release.identity.model,
      harnessSha256: release.identity.harnessSha256,
      releaseId: release.id,
      releaseManifestSha256: release.manifestSha256,
      status: 'completed',
      createdAt: '2026-08-20T00:00:01.000Z',
      updatedAt: '2026-08-20T00:00:02.000Z',
      finishedAt: '2026-08-20T00:00:02.000Z',
      cases: [{ caseId: 'case-1', name: 'fixture', status: 'passed', assertions: [] }],
      summary: { total: 1, passed: 1, failed: 0, errors: 0 },
      review: { status: 'accepted', reviewedAt: '2026-08-20T00:00:03.000Z' },
    }

    attempted = promoteReleaseManifest(release, 'shadow', 'test', { auditValid: true, benchmark })
    expect(attempted.missing).toEqual([])
    release = attempted.release
    const probe: PlatformTask = {
      id: 'probe-1',
      agentId: agent.id,
      source: 'console',
      taskKind: 'log-query',
      input: { environment: 'production' },
      prompt: 'probe',
      status: 'succeeded',
      createdAt: '2026-08-20T00:00:01.000Z',
      updatedAt: '2026-08-20T00:00:02.000Z',
      releaseId: release.id,
      releaseManifestSha256: release.manifestSha256,
      deliveryEnvironment: 'shadow',
      evidence: {
        sha256: 'b'.repeat(64),
        eventCount: 1,
        notificationCount: 1,
        executionMode: 'deterministic',
        modelInvoked: false,
        toolCallCount: 1,
        bundleId: 'bundle-1',
        bundleSha256: 'c'.repeat(64),
        releaseId: release.id,
        deliveryEnvironment: 'shadow',
      },
    }

    release = recordReleaseVerification(release, { kind: 'shadow-scorecard', status: 'passed', evidenceSha256: '3'.repeat(64), recordedBy: 'reviewer' })
    const probeEvidence = probe.evidence
    if (probeEvidence === undefined) throw new Error('fixture probe evidence is missing')
    const evalProbe: PlatformTask = {
      ...probe,
      deliveryEnvironment: 'eval',
      evidence: { ...probeEvidence, deliveryEnvironment: 'eval' },
    }
    attempted = promoteReleaseManifest(release, 'production', 'release-manager', { auditValid: true, benchmark, probe: evalProbe })
    expect(attempted.missing.map(item => item.id)).toEqual(['probe.production-read-only'])
    attempted = promoteReleaseManifest(release, 'production', 'release-manager', { auditValid: true, benchmark, probe })
    expect(attempted.missing).toEqual([])
    release = attempted.release
    expect(release).toMatchObject({ environment: 'production', status: 'production' })

    release = freezeReleaseManifest(release, 'ops', 'sentinel regression')
    expect(release.status).toBe('frozen')
    release = rollbackReleaseManifest(release, 'ops', 'restore shadow')
    expect(release).toMatchObject({ environment: 'shadow', status: 'canary' })
    expect(verifyReleaseManifest(release)).toBe(true)

    expect(verifyReleaseManifest({ ...release, version: '9.9.9' })).toBe(false)
  })

  it('changes release tool identity when the implementation content changes', async () => {
    const agent = await fixture()
    const first = await createReleaseManifest(agent, { version: '1.0.0', sourceRevision: 'fixture-commit', actor: 'test' })
    const toolPath = agent.delivery?.toolImplementations[0]?.path
    if (toolPath === undefined) throw new Error('fixture tool path is missing')
    await writeFile(toolPath, 'def read_logs(): return "changed"\n')
    const second = await createReleaseManifest(agent, { version: '1.0.1', sourceRevision: 'fixture-commit', actor: 'test' })
    expect(second.identity.toolImplementations?.[0]?.sha256).not.toBe(first.identity.toolImplementations?.[0]?.sha256)
    expect(second.identity.toolContractSha256).not.toBe(first.identity.toolContractSha256)
  })
})
