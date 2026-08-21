import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { canonicalSha256, sealReleaseManifest } from '../src/platform/delivery.ts'
import {
  createExperimentScorecard,
  EXPERIMENT_SUITE_SCHEMA_VERSION,
  runExperiment,
  sealExperimentSuite,
  verifyExperimentRunRecord,
  verifyExperimentScorecard,
  verifyExperimentSuite,
  type ExperimentCase,
  type ExperimentClock,
  type ExperimentRunRecord,
  type ExperimentScorecard,
  type ExperimentSuite,
} from '../src/platform/experiment.ts'
import {
  projectLegacyReleaseManifest,
  promoteAgentDeployment,
  splitLegacyReleaseManifest,
  verifyAgentDeployment,
  verifyImmutableAgentRelease,
  type AgentDeployment,
  type ImmutableAgentRelease,
} from '../src/platform/release-deployment.ts'
import {
  scanSanitizedPayload,
  sealSanitizedEnvelope,
  verifySanitizedEnvelope,
  type SanitizedEnvelope,
} from '../src/platform/handoff.ts'
import type { AgentReleaseManifest, ReleaseGateResult } from '../src/platform/types.ts'

const sha = (value: unknown): string => canonicalSha256(value)

function releaseFixture(environment: 'eval' | 'shadow' = 'eval'): AgentReleaseManifest {
  const at = '2026-08-21T03:00:00.000Z'
  const gates: ReleaseGateResult[] = [
    { id: 'verification.tests', requiredFrom: 'eval', status: 'passed', reason: 'fixture tests passed' },
    { id: 'verification.build', requiredFrom: 'eval', status: 'passed', reason: 'fixture build passed' },
    { id: 'benchmark.automatic', requiredFrom: 'shadow', status: 'passed', reason: 'frozen fixture passed' },
    { id: 'probe.production-read-only', requiredFrom: 'production', status: 'pending', reason: 'outside Phase 1' },
    { id: 'benchmark.human-review', requiredFrom: 'production', status: 'pending', reason: 'outside Phase 1' },
    { id: 'shadow.scorecard', requiredFrom: 'production', status: 'pending', reason: 'outside Phase 1' },
  ]
  return sealReleaseManifest({
    schemaVersion: 1,
    id: 'release-phase1-fixture',
    agentId: 'aibaji-business-auditor',
    version: '0.1.2-phase1',
    policyVersion: 'agent-delivery/v1',
    status: environment === 'eval' ? 'trial' : 'canary',
    environment,
    active: false,
    createdAt: at,
    updatedAt: at,
    sourceRevision: 'c8497b7108d3c57a8ca2830a75f92d3a4225a49d',
    identity: {
      sourceSha256: sha('source'),
      configSha256: sha('config'),
      harnessSha256: sha('harness'),
      toolContractSha256: sha('tool-contract'),
      toolImplementations: [{ name: 'experiment-runner', path: 'scripts/experiment-shadow-loop-v1-lib.mjs', sha256: sha('runner') }],
      runnerKind: 'kimi-code',
      provider: 'managed:kimi-code',
      model: 'kimi-code/k3',
      permissionMode: 'read-only',
      externalNetwork: false,
    },
    artifacts: [
      { kind: 'requirements', version: '1.0.0', path: 'docs/delivery/experiment-shadow-loop-v1/REQUIREMENTS.md', sha256: sha('requirements') },
      { kind: 'design', version: '1.0.0', path: 'docs/delivery/experiment-shadow-loop-v1/DESIGN.md', sha256: sha('design') },
      { kind: 'evaluation', version: '1.0.0', path: 'docs/delivery/experiment-shadow-loop-v1/EVALUATION.md', sha256: sha('evaluation') },
    ],
    verifications: [],
    benchmarkRunId: 'experiment-phase1-fixture',
    gates,
    transitions: [
      { at, actor: 'fixture', action: 'created', toEnvironment: 'dev' },
      { at, actor: 'fixture', action: 'promoted', fromEnvironment: 'dev', toEnvironment: 'eval' },
      ...(environment === 'shadow' ? [{ at, actor: 'fixture', action: 'promoted' as const, fromEnvironment: 'eval' as const, toEnvironment: 'shadow' as const }] : []),
    ],
  })
}

const outputs: Record<string, Record<string, unknown>> = {
  'h3-scope-reconstruction': {
    recommendedWorkflowIds: ['7', '12', '24', '72'],
    unchangedWorkflowIds: ['68', '69', '70'],
  },
  'h3-acceptance-boundary': {
    draft: 'passed',
    trial: 'passed',
    publish: 'passed',
    productionReadback: 'passed_graph_only',
    taskOutcome: 'not_verified',
    videoOutcome: 'not_verified',
    runtimeAcceptance: false,
  },
}

function experimentCase(caseId: string): ExperimentCase {
  const output = outputs[caseId]
  if (output === undefined) throw new Error('unknown fixture case')
  return {
    caseId,
    fixtureId: `fixture-${caseId}`,
    fixtureDigest: sha(['fixture', caseId]),
    dataBoundary: 'frozen-fixture',
    expectedOutputDigests: { 'candidate-o1': sha(output) },
  }
}

class FixtureClock implements ExperimentClock {
  private wall = Date.parse('2026-08-21T03:10:00.000Z')
  private monotonic = 0
  now(): Date { const result = new Date(this.wall); this.wall += 1; return result }
  monotonicMs(): number { return this.monotonic++ }
}

describe('Experiment & Shadow Loop V1', () => {
  it('round-trips the legacy composite while keeping Release immutable across Deployment promotion', () => {
    const legacy = releaseFixture()
    const split = splitLegacyReleaseManifest(legacy)
    expect(verifyImmutableAgentRelease(split.release)).toBe(true)
    expect(verifyAgentDeployment(split.deployment)).toBe(true)
    expect(Object.isFrozen(split.release.identity)).toBe(true)
    expect(projectLegacyReleaseManifest(split.release, split.deployment)).toEqual(legacy)

    const releaseDigestBefore = split.release.releaseDigest
    const promoted = promoteAgentDeployment(split.deployment, 'shadow', 'fixture', '2026-08-21T03:20:00.000Z')
    expect(promoted.environment).toBe('shadow')
    expect(promoted.deploymentDigest).not.toBe(split.deployment.deploymentDigest)
    expect(promoted.releaseDigest).toBe(split.release.releaseDigest)
    expect(split.release.releaseDigest).toBe(releaseDigestBefore)
    expect(verifyAgentDeployment(promoted)).toBe(true)
  })

  it('keeps Production fail-closed behind independently missing gates', () => {
    const { deployment } = splitLegacyReleaseManifest(releaseFixture('shadow'))
    expect(() => promoteAgentDeployment(deployment, 'production', 'fixture'))
      .toThrow('probe.production-read-only, benchmark.human-review, shadow.scorecard')
  })

  it('runs two frozen cases across three seeded repeats and seals records plus scorecard', async () => {
    const { release, deployment } = splitLegacyReleaseManifest(releaseFixture())
    const suite = sealExperimentSuite({
      schemaVersion: EXPERIMENT_SUITE_SCHEMA_VERSION,
      experimentId: 'aibaji-business-auditor-phase1',
      orderSeed: 20260821,
      seeds: [17, 29, 43],
      candidates: [{
        candidateId: 'candidate-o1',
        variant: 'deterministic-fixture-adapter',
        implementationDigest: sha('candidate-o1'),
        releaseId: release.releaseId,
        releaseDigest: release.releaseDigest,
        deploymentId: deployment.deploymentId,
        deploymentDigest: deployment.deploymentDigest,
        deliveryEnvironment: 'eval',
      }],
      cases: [experimentCase('h3-scope-reconstruction'), experimentCase('h3-acceptance-boundary')],
    })
    const records = await runExperiment(suite, async ({ case: item }) => ({
      output: outputs[item.caseId],
      hardGatePassed: true,
      modelInvocations: { status: 'available', value: { count: 0 }, sourceRef: 'runner://experiment-v1' },
      toolCalls: { status: 'available', value: { count: 0, names: [] }, sourceRef: 'runner://experiment-v1' },
      usage: { status: 'not-applicable', reasonCode: 'no-model-invocation' },
      cost: { status: 'not-applicable', reasonCode: 'no-billable-provider-call' },
      evidence: [{ type: 'frozen.fixture', digest: item.fixtureDigest, occurredAt: '2026-08-20T00:00:00.000Z', sourceRef: `fixture://${item.fixtureId}` }],
    }), new FixtureClock())

    expect(verifyExperimentSuite(suite)).toBe(true)
    expect(records).toHaveLength(6)
    expect(new Set(records.map(item => item.runId))).toHaveLength(6)
    expect(records.every(verifyExperimentRunRecord)).toBe(true)
    expect(records.every(item => item.status === 'passed' && item.truth.live === false && item.truth.recorded)).toBe(true)
    expect(records.map(item => `${item.caseId}:${item.seed}`).sort()).toEqual([
      'h3-acceptance-boundary:17', 'h3-acceptance-boundary:29', 'h3-acceptance-boundary:43',
      'h3-scope-reconstruction:17', 'h3-scope-reconstruction:29', 'h3-scope-reconstruction:43',
    ])
    const scorecard = createExperimentScorecard(suite, records, '2026-08-21T03:30:00.000Z')
    expect(verifyExperimentScorecard(scorecard)).toBe(true)
    expect(scorecard).toMatchObject({
      runCount: 6,
      productionPromotionAllowed: false,
      candidates: [{ runCount: 6, passed: 6, failed: 0, hardGatePassRate: 1, deterministicHashStable: true }],
    })
    expect(scorecard.candidates[0]?.usage.status).toBe('not-applicable')
    expect(scorecard.candidates[0]?.cost.status).toBe('not-applicable')
    expect(scorecard.gates.find(item => item.id === 'promotion.production')?.status).toBe('blocked')
    const first = records[0]
    if (first === undefined) throw new Error('fixture record is missing')
    expect(() => createExperimentScorecard(suite, [first, ...records.slice(0, -1)])).toThrow('incomplete or invalid')
  })

  it('rejects raw content and credentials while accepting digest-only handoff payloads', () => {
    expect(scanSanitizedPayload({ prompt: 'raw', nested: { apiToken: 'value' } })).toEqual([
      { path: 'prompt', reason: 'forbidden field' },
      { path: 'nested.apiToken', reason: 'forbidden field' },
    ])
    const envelope = sealSanitizedEnvelope({
      kind: 'aibaji.experiment-handoff',
      occurredAt: '2026-08-21T03:30:00.000Z',
      observedAt: '2026-08-21T03:30:01.000Z',
      payload: { releaseDigest: sha('release'), evidence: [{ type: 'fixture', digest: sha('evidence'), sourceRef: 'fixture://phase1' }] },
    })
    expect(verifySanitizedEnvelope(envelope)).toBe(true)
    expect(verifySanitizedEnvelope({ ...envelope, payload: { ...envelope.payload, releaseDigest: sha('tampered') } })).toBe(false)
  })

  it('verifies the frozen native bundle and records the strict legacy incompatibility', async () => {
    type NativePayload = {
      release: ImmutableAgentRelease
      deployment: AgentDeployment
      experiment: { suite: ExperimentSuite; runRecords: ExperimentRunRecord[]; scorecard: ExperimentScorecard }
    }
    type CompatibilityReport = {
      status: string
      importable: boolean
      nativeBundle: { payloadDigest: string; fileSha256: string }
      incompatibilities: Array<{ code: string }>
      projectionSource: { release: AgentReleaseManifest; recordedRun: ExperimentRunRecord }
      projectionSourceDigest: string
    }
    type TransferManifest = {
      sourceIdentity: { releaseDigest: string; sourceSha256: string }
      producer: { contractImplementation: { path: string; fileSha256: string } }
    }
    const nativeText = await readFile('docs/delivery/experiment-shadow-loop-v1/native-bundle.json', 'utf8')
    const reportText = await readFile('docs/delivery/experiment-shadow-loop-v1/legacy-incompatibility-report.json', 'utf8')
    const transferText = await readFile('docs/delivery/experiment-shadow-loop-v1/native-transfer-manifest.json', 'utf8')
    const native = JSON.parse(nativeText) as SanitizedEnvelope<NativePayload>
    const report = JSON.parse(reportText) as CompatibilityReport
    const transfer = JSON.parse(transferText) as TransferManifest

    expect(verifySanitizedEnvelope(native)).toBe(true)
    expect(verifyImmutableAgentRelease(native.payload.release)).toBe(true)
    expect(verifyAgentDeployment(native.payload.deployment)).toBe(true)
    expect(verifyExperimentSuite(native.payload.experiment.suite)).toBe(true)
    expect(native.payload.experiment.runRecords).toHaveLength(6)
    expect(native.payload.experiment.runRecords.every(verifyExperimentRunRecord)).toBe(true)
    expect(verifyExperimentScorecard(native.payload.experiment.scorecard)).toBe(true)
    const fileDigest = async (path: string): Promise<string> => createHash('sha256').update(await readFile(path)).digest('hex')
    const frozenSourceSha256 = 'dff648301b3ce725081af4487f0142487bbf11e6d75a7b5236f5a4b56b93ce0e'
    expect(native.payload.release.identity.sourceSha256).toBe(frozenSourceSha256)
    expect(transfer.sourceIdentity.sourceSha256).toBe(frozenSourceSha256)
    const { releaseDigest, ...releaseBody } = native.payload.release
    expect(releaseDigest).toBe(canonicalSha256(releaseBody))
    expect(transfer.sourceIdentity.releaseDigest).toBe(releaseDigest)
    expect(transfer.producer.contractImplementation.path).toBe('src/platform/native-contract.ts')
    expect(native.payload.release.identity.harnessSha256).toBe(await fileDigest('src/platform/experiment.ts'))
    expect(native.payload.release.identity.configSha256).toBe(canonicalSha256({
      experimentId: native.payload.experiment.suite.experimentId,
      orderSeed: native.payload.experiment.suite.orderSeed,
      seeds: native.payload.experiment.suite.seeds,
    }))
    const implementations = native.payload.release.identity.toolImplementations ?? []
    for (const item of implementations) expect(item.sha256).toBe(await fileDigest(item.path))
    expect(native.payload.release.identity.toolContractSha256).toBe(canonicalSha256({ externalNetwork: false, writes: false, implementations }))
    for (const item of native.payload.release.artifacts) expect(item.sha256).toBe(await fileDigest(item.path))
    expect(nativeText).not.toMatch(/\/Users\/|\bBearer\s+|-----BEGIN .*PRIVATE KEY-----/)
    expect(report).toMatchObject({ status: 'incompatible', importable: false })
    expect(report.nativeBundle.payloadDigest).toBe(native.payloadDigest)
    expect(report.nativeBundle.fileSha256).toBe(createHash('sha256').update(nativeText).digest('hex'))
    expect(report.incompatibilities.map(item => item.code)).toEqual([
      'source-schema-version', 'release-shape', 'run-cardinality', 'exact-key-contract-unverified',
    ])
    expect(report.projectionSourceDigest).toBe(canonicalSha256({
      release: report.projectionSource.release,
      recordedRun: report.projectionSource.recordedRun,
    }))
    expect(scanSanitizedPayload(report)).toEqual([])
  })
})
