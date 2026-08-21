import { performance } from 'node:perf_hooks'
import { canonicalSha256 } from './delivery.ts'
import type { DeliveryEnvironment } from './types.ts'

export const EXPERIMENT_SUITE_SCHEMA_VERSION = 'agent-experiment-suite/v1' as const
export const RUN_RECORD_SCHEMA_VERSION = 'experiment-run-record/v1' as const
export const SCORECARD_SCHEMA_VERSION = 'experiment-scorecard/v1' as const

export type ExperimentDataBoundary = 'synthetic' | 'frozen-fixture' | 'read-only-fixture'

export type Measurement<T> =
  | { status: 'available'; value: T; sourceRef: string }
  | { status: 'unavailable'; reasonCode: string }
  | { status: 'not-applicable'; reasonCode: string }

export interface ExperimentEvidenceRef {
  type: string
  digest: string
  occurredAt: string
  sourceRef: string
}

export interface ExperimentCandidate {
  candidateId: string
  variant: string
  implementationDigest: string
  releaseId: string
  releaseDigest: string
  deploymentId: string
  deploymentDigest: string
  deliveryEnvironment: Exclude<DeliveryEnvironment, 'production'>
}

export interface ExperimentCase {
  caseId: string
  fixtureId: string
  fixtureDigest: string
  dataBoundary: ExperimentDataBoundary
  expectedOutputDigests: Record<string, string>
}

export interface ExperimentSuite {
  schemaVersion: typeof EXPERIMENT_SUITE_SCHEMA_VERSION
  experimentId: string
  orderSeed: number
  seeds: number[]
  candidates: ExperimentCandidate[]
  cases: ExperimentCase[]
  suiteDigest: string
}

export interface ExperimentExecutionResult {
  output: unknown
  hardGatePassed: boolean
  modelInvocations: Measurement<{ count: number }>
  toolCalls: Measurement<{ count: number; names: string[] }>
  usage: Measurement<{ inputTokens: number; cachedInputTokens: number; outputTokens: number }>
  cost: Measurement<{ amountMinor: string; currency: string }>
  evidence: ExperimentEvidenceRef[]
}

export interface ExperimentRunRecord {
  schemaVersion: typeof RUN_RECORD_SCHEMA_VERSION
  runId: string
  experimentId: string
  suiteDigest: string
  candidateId: string
  variant: string
  releaseId: string
  releaseDigest: string
  deploymentId: string
  deploymentDigest: string
  deliveryEnvironment: Exclude<DeliveryEnvironment, 'production'>
  caseId: string
  fixtureId: string
  fixtureDigest: string
  dataBoundary: ExperimentDataBoundary
  seed: number
  repeatIndex: number
  truth: {
    live: false
    recorded: true
    simulated: boolean
    basis: ExperimentDataBoundary
  }
  lifecycle: {
    state: 'completed' | 'failed'
    queuedAt: string
    startedAt: string
    finishedAt: string
    occurredAt: string
    observedAt: string
  }
  timing: { queueWaitMs: number; executionMs: number; endToEndMs: number }
  status: 'passed' | 'failed'
  hardGatePassed: boolean
  outputDigest?: string
  expectedOutputDigest: string
  modelInvocations: Measurement<{ count: number }>
  toolCalls: Measurement<{ count: number; names: string[] }>
  usage: Measurement<{ inputTokens: number; cachedInputTokens: number; outputTokens: number }>
  cost: Measurement<{ amountMinor: string; currency: string }>
  evidence: ExperimentEvidenceRef[]
  failure?: { code: string; messageDigest: string }
  recordDigest: string
}

export interface CandidateScore {
  candidateId: string
  variant: string
  runCount: number
  passed: number
  failed: number
  hardGatePassRate: number
  deterministicHashStable: boolean
  p50ExecutionMs: number
  p95ExecutionMs: number
  modelInvocations: Measurement<{ count: number }>
  toolCalls: Measurement<{ count: number }>
  usage: Measurement<{ inputTokens: number; cachedInputTokens: number; outputTokens: number }>
  cost: Measurement<{ amountMinor: string; currency: string }>
}

export interface ExperimentScorecard {
  schemaVersion: typeof SCORECARD_SCHEMA_VERSION
  experimentId: string
  suiteDigest: string
  createdAt: string
  runCount: number
  candidates: CandidateScore[]
  gates: Array<{ id: string; status: 'passed' | 'blocked' | 'deferred'; reason: string }>
  productionPromotionAllowed: false
  scorecardDigest: string
}

export interface ExperimentClock {
  now(): Date
  monotonicMs(): number
}

export type ExperimentExecutor = (input: { candidate: ExperimentCandidate; case: ExperimentCase; seed: number; repeatIndex: number }) => Promise<ExperimentExecutionResult>

const defaultClock: ExperimentClock = { now: () => new Date(), monotonicMs: () => performance.now() }
const DIGEST = /^[a-f0-9]{64}$/
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/

function bodyDigest<T extends { suiteDigest?: string; recordDigest?: string; scorecardDigest?: string }>(value: T, digestKey: 'suiteDigest' | 'recordDigest' | 'scorecardDigest'): string {
  const body = { ...value }
  delete body[digestKey]
  return canonicalSha256(body)
}

function assertId(value: string, field: string): void {
  if (!ID.test(value)) throw new TypeError(`${field} is invalid`)
}

function assertDigest(value: string, field: string): void {
  if (!DIGEST.test(value)) throw new TypeError(`${field} must be a SHA-256 digest`)
}

function assertEvidence(ref: ExperimentEvidenceRef): void {
  if (!/^[a-z][a-z0-9.-]{1,63}$/.test(ref.type)) throw new TypeError('evidence.type is invalid')
  assertDigest(ref.digest, 'evidence.digest')
  if (!/^\d{4}-\d{2}-\d{2}T/.test(ref.occurredAt)) throw new TypeError('evidence.occurredAt must be ISO text')
  if (!/^(?:fixture|state|repo|api|record):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(ref.sourceRef) || ref.sourceRef.includes('..')) {
    throw new TypeError('evidence.sourceRef must be a bounded logical reference')
  }
}

function assertMeasurement<T>(measurement: Measurement<T>, field: string): void {
  if (measurement.status === 'available') {
    if (!/^(?:provider|runner|fixture|record):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(measurement.sourceRef)) throw new TypeError(`${field}.sourceRef is invalid`)
  } else if (!/^[a-z][a-z0-9-]{2,127}$/.test(measurement.reasonCode)) {
    throw new TypeError(`${field}.reasonCode is invalid`)
  }
}

export function sealExperimentSuite(input: Omit<ExperimentSuite, 'suiteDigest'>): ExperimentSuite {
  if (input.schemaVersion !== EXPERIMENT_SUITE_SCHEMA_VERSION) throw new TypeError('experiment suite schemaVersion is unsupported')
  assertId(input.experimentId, 'experimentId')
  if (!Number.isSafeInteger(input.orderSeed)) throw new TypeError('orderSeed must be a safe integer')
  if (input.seeds.length < 3 || new Set(input.seeds).size !== input.seeds.length || input.seeds.some(seed => !Number.isSafeInteger(seed))) {
    throw new TypeError('experiment requires at least three unique integer seeds')
  }
  if (input.candidates.length === 0 || new Set(input.candidates.map(item => item.candidateId)).size !== input.candidates.length) throw new TypeError('experiment candidates must be non-empty and unique')
  if (input.cases.length < 2 || new Set(input.cases.map(item => item.caseId)).size !== input.cases.length) throw new TypeError('experiment requires at least two unique cases')
  const candidateIds = new Set(input.candidates.map(item => item.candidateId))
  for (const candidate of input.candidates) {
    assertId(candidate.candidateId, 'candidateId')
    assertDigest(candidate.implementationDigest, 'candidate.implementationDigest')
    assertDigest(candidate.releaseDigest, 'candidate.releaseDigest')
    assertDigest(candidate.deploymentDigest, 'candidate.deploymentDigest')
    if (!( ['dev', 'eval', 'shadow'] as readonly string[]).includes(candidate.deliveryEnvironment)) {
      throw new TypeError('Production candidates are forbidden in Experiment V1')
    }
  }
  for (const item of input.cases) {
    assertId(item.caseId, 'caseId')
    assertId(item.fixtureId, 'fixtureId')
    assertDigest(item.fixtureDigest, 'case.fixtureDigest')
    if (!['synthetic', 'frozen-fixture', 'read-only-fixture'].includes(item.dataBoundary)) throw new TypeError('case.dataBoundary is unsupported')
    if (Object.keys(item.expectedOutputDigests).length !== candidateIds.size || Object.keys(item.expectedOutputDigests).some(id => !candidateIds.has(id))) {
      throw new TypeError(`case ${item.caseId} must define one expected output digest per candidate`)
    }
    for (const digest of Object.values(item.expectedOutputDigests)) assertDigest(digest, 'case.expectedOutputDigest')
  }
  const body = JSON.parse(JSON.stringify(input)) as Omit<ExperimentSuite, 'suiteDigest'>
  return { ...body, suiteDigest: canonicalSha256(body) }
}

export function verifyExperimentSuite(suite: ExperimentSuite): boolean {
  try {
    const { suiteDigest, ...body } = suite
    return DIGEST.test(suiteDigest) && sealExperimentSuite(body).suiteDigest === suiteDigest
  } catch {
    return false
  }
}

function schedule(suite: ExperimentSuite): Array<{ candidate: ExperimentCandidate; case: ExperimentCase; seed: number; repeatIndex: number }> {
  return suite.candidates.flatMap(candidate => suite.cases.flatMap(item => suite.seeds.map((seed, index) => ({ candidate, case: item, seed, repeatIndex: index + 1 }))))
    .sort((left, right) => canonicalSha256([suite.orderSeed, left.candidate.candidateId, left.case.caseId, left.seed]).localeCompare(canonicalSha256([suite.orderSeed, right.candidate.candidateId, right.case.caseId, right.seed])))
}

function runIdFor(suiteDigest: string, candidateId: string, caseId: string, seed: number): string {
  return `run-${canonicalSha256([suiteDigest, candidateId, caseId, seed]).slice(0, 32)}`
}

function rounded(value: number): number {
  return Math.max(0, Math.round(value * 1000) / 1000)
}

function unavailableMeasurements(): Pick<ExperimentRunRecord, 'modelInvocations' | 'toolCalls' | 'usage' | 'cost'> {
  return {
    modelInvocations: { status: 'unavailable', reasonCode: 'executor-failed-before-measurement' },
    toolCalls: { status: 'unavailable', reasonCode: 'executor-failed-before-measurement' },
    usage: { status: 'unavailable', reasonCode: 'executor-failed-before-measurement' },
    cost: { status: 'unavailable', reasonCode: 'executor-failed-before-measurement' },
  }
}

export async function runExperiment(suite: ExperimentSuite, executor: ExperimentExecutor, clock: ExperimentClock = defaultClock): Promise<ExperimentRunRecord[]> {
  if (!verifyExperimentSuite(suite)) throw new TypeError('experiment suite verification failed')
  const records: ExperimentRunRecord[] = []
  for (const item of schedule(suite)) {
    const queuedAt = clock.now().toISOString()
    const queueStart = clock.monotonicMs()
    const startedAt = clock.now().toISOString()
    const executionStart = clock.monotonicMs()
    const expectedOutputDigest = item.case.expectedOutputDigests[item.candidate.candidateId]
    if (expectedOutputDigest === undefined) throw new TypeError('expected output digest is missing')
    let execution: ExperimentExecutionResult | undefined
    let failure: ExperimentRunRecord['failure']
    try {
      execution = await executor(item)
      assertMeasurement(execution.modelInvocations, 'modelInvocations')
      assertMeasurement(execution.toolCalls, 'toolCalls')
      assertMeasurement(execution.usage, 'usage')
      assertMeasurement(execution.cost, 'cost')
      for (const ref of execution.evidence) assertEvidence(ref)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      failure = { code: 'executor-error', messageDigest: canonicalSha256(message) }
    }
    const executionEnd = clock.monotonicMs()
    const finishedAt = clock.now().toISOString()
    const observedAt = clock.now().toISOString()
    const outputDigest = execution === undefined ? undefined : canonicalSha256(execution.output)
    const hardGatePassed = execution?.hardGatePassed === true && outputDigest === expectedOutputDigest
    const runId = runIdFor(suite.suiteDigest, item.candidate.candidateId, item.case.caseId, item.seed)
    const base: Omit<ExperimentRunRecord, 'recordDigest'> = {
      schemaVersion: RUN_RECORD_SCHEMA_VERSION,
      runId,
      experimentId: suite.experimentId,
      suiteDigest: suite.suiteDigest,
      candidateId: item.candidate.candidateId,
      variant: item.candidate.variant,
      releaseId: item.candidate.releaseId,
      releaseDigest: item.candidate.releaseDigest,
      deploymentId: item.candidate.deploymentId,
      deploymentDigest: item.candidate.deploymentDigest,
      deliveryEnvironment: item.candidate.deliveryEnvironment,
      caseId: item.case.caseId,
      fixtureId: item.case.fixtureId,
      fixtureDigest: item.case.fixtureDigest,
      dataBoundary: item.case.dataBoundary,
      seed: item.seed,
      repeatIndex: item.repeatIndex,
      truth: { live: false, recorded: true, simulated: item.case.dataBoundary === 'synthetic', basis: item.case.dataBoundary },
      lifecycle: { state: execution === undefined ? 'failed' : 'completed', queuedAt, startedAt, finishedAt, occurredAt: finishedAt, observedAt },
      timing: { queueWaitMs: rounded(executionStart - queueStart), executionMs: rounded(executionEnd - executionStart), endToEndMs: rounded(executionEnd - queueStart) },
      status: hardGatePassed ? 'passed' : 'failed',
      hardGatePassed,
      ...(outputDigest === undefined ? {} : { outputDigest }),
      expectedOutputDigest,
      ...(execution === undefined ? unavailableMeasurements() : {
        modelInvocations: execution.modelInvocations,
        toolCalls: execution.toolCalls,
        usage: execution.usage,
        cost: execution.cost,
      }),
      evidence: execution?.evidence ?? [],
      ...(failure === undefined ? {} : { failure }),
    }
    records.push({ ...base, recordDigest: canonicalSha256(base) })
  }
  return records
}

export function verifyExperimentRunRecord(record: ExperimentRunRecord): boolean {
  try {
    assertDigest(record.recordDigest, 'recordDigest')
    assertDigest(record.suiteDigest, 'suiteDigest')
    assertDigest(record.releaseDigest, 'releaseDigest')
    assertDigest(record.deploymentDigest, 'deploymentDigest')
    assertDigest(record.fixtureDigest, 'fixtureDigest')
    assertDigest(record.expectedOutputDigest, 'expectedOutputDigest')
    if (record.outputDigest !== undefined) assertDigest(record.outputDigest, 'outputDigest')
    for (const ref of record.evidence) assertEvidence(ref)
    return bodyDigest(record, 'recordDigest') === record.recordDigest
  } catch {
    return false
  }
}

function percentile(values: number[], quantile: number): number {
  if (values.length === 0) return 0
  const ordered = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.ceil(ordered.length * quantile) - 1)
  return ordered[index] ?? 0
}

function aggregateCount(records: ExperimentRunRecord[], field: 'modelInvocations' | 'toolCalls'): Measurement<{ count: number }> {
  const measurements = records.map(record => record[field])
  if (measurements.every(item => item.status === 'available')) {
    return { status: 'available', value: { count: measurements.reduce((sum, item) => sum + (item.status === 'available' ? item.value.count : 0), 0) }, sourceRef: 'record://experiment-runs' }
  }
  if (measurements.every(item => item.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'all-runs-not-applicable' }
  return { status: 'unavailable', reasonCode: 'one-or-more-run-measurements-unavailable' }
}

function aggregateUsage(records: ExperimentRunRecord[]): CandidateScore['usage'] {
  if (records.every(record => record.usage.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'no-model-invocation' }
  if (!records.every(record => record.usage.status === 'available')) return { status: 'unavailable', reasonCode: 'one-or-more-run-usage-measurements-unavailable' }
  return {
    status: 'available',
    value: records.reduce((sum, record) => record.usage.status === 'available' ? {
      inputTokens: sum.inputTokens + record.usage.value.inputTokens,
      cachedInputTokens: sum.cachedInputTokens + record.usage.value.cachedInputTokens,
      outputTokens: sum.outputTokens + record.usage.value.outputTokens,
    } : sum, { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }),
    sourceRef: 'record://experiment-runs',
  }
}

function aggregateCost(records: ExperimentRunRecord[]): CandidateScore['cost'] {
  if (records.every(record => record.cost.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'no-billable-provider-call' }
  if (!records.every(record => record.cost.status === 'available')) return { status: 'unavailable', reasonCode: 'one-or-more-run-cost-measurements-unavailable' }
  const available = records.flatMap(record => record.cost.status === 'available' ? [record.cost.value] : [])
  const currencies = new Set(available.map(item => item.currency))
  if (currencies.size !== 1 || available.some(item => !/^-?[0-9]+$/.test(item.amountMinor))) return { status: 'unavailable', reasonCode: 'cost-units-not-aggregatable' }
  const amount = available.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n)
  return { status: 'available', value: { amountMinor: amount.toString(), currency: available[0]?.currency ?? 'UNKNOWN' }, sourceRef: 'record://experiment-runs' }
}

export function createExperimentScorecard(suite: ExperimentSuite, records: ExperimentRunRecord[], createdAt = new Date().toISOString()): ExperimentScorecard {
  if (!verifyExperimentSuite(suite)) throw new TypeError('experiment suite verification failed')
  const expectedItems = schedule(suite)
  const expectedByRunId = new Map(expectedItems.map(item => [runIdFor(suite.suiteDigest, item.candidate.candidateId, item.case.caseId, item.seed), item]))
  const seen = new Set<string>()
  const invalid = records.some(record => {
    const expected = expectedByRunId.get(record.runId)
    if (expected === undefined || seen.has(record.runId)) return true
    seen.add(record.runId)
    return !verifyExperimentRunRecord(record) ||
      record.suiteDigest !== suite.suiteDigest ||
      record.candidateId !== expected.candidate.candidateId ||
      record.releaseId !== expected.candidate.releaseId ||
      record.releaseDigest !== expected.candidate.releaseDigest ||
      record.deploymentId !== expected.candidate.deploymentId ||
      record.deploymentDigest !== expected.candidate.deploymentDigest ||
      record.deliveryEnvironment !== expected.candidate.deliveryEnvironment ||
      record.caseId !== expected.case.caseId ||
      record.fixtureId !== expected.case.fixtureId ||
      record.fixtureDigest !== expected.case.fixtureDigest ||
      record.expectedOutputDigest !== expected.case.expectedOutputDigests[expected.candidate.candidateId] ||
      record.seed !== expected.seed ||
      record.repeatIndex !== expected.repeatIndex
  })
  if (records.length !== expectedItems.length || seen.size !== expectedItems.length || invalid) throw new TypeError('experiment records are incomplete or invalid')
  const candidates = suite.candidates.map(candidate => {
    const selected = records.filter(record => record.candidateId === candidate.candidateId)
    const stable = suite.cases.every(item => new Set(selected.filter(record => record.caseId === item.caseId).map(record => record.outputDigest)).size === 1)
    const passed = selected.filter(record => record.status === 'passed').length
    return {
      candidateId: candidate.candidateId,
      variant: candidate.variant,
      runCount: selected.length,
      passed,
      failed: selected.length - passed,
      hardGatePassRate: selected.length === 0 ? 0 : passed / selected.length,
      deterministicHashStable: stable,
      p50ExecutionMs: percentile(selected.map(record => record.timing.executionMs), 0.5),
      p95ExecutionMs: percentile(selected.map(record => record.timing.executionMs), 0.95),
      modelInvocations: aggregateCount(selected, 'modelInvocations'),
      toolCalls: aggregateCount(selected, 'toolCalls'),
      usage: aggregateUsage(selected),
      cost: aggregateCost(selected),
    }
  })
  const automaticPassed = candidates.every(candidate => candidate.failed === 0 && candidate.deterministicHashStable)
  const body: Omit<ExperimentScorecard, 'scorecardDigest'> = {
    schemaVersion: SCORECARD_SCHEMA_VERSION,
    experimentId: suite.experimentId,
    suiteDigest: suite.suiteDigest,
    createdAt,
    runCount: records.length,
    candidates,
    gates: [
      { id: 'experiment.automatic', status: automaticPassed ? 'passed' : 'blocked', reason: automaticPassed ? 'all seeded fixture runs passed and output digests were stable' : 'one or more fixture runs failed or varied' },
      { id: 'probe.production-read-only', status: 'deferred', reason: 'Production read-only probe is outside Phase 1 authorization' },
      { id: 'review.human-blind', status: 'deferred', reason: 'independent blind review has not been performed' },
      { id: 'scorecard.shadow-7-14d', status: 'deferred', reason: 'longitudinal Shadow observation has not been performed' },
      { id: 'promotion.production', status: 'blocked', reason: 'Production promotion is forbidden until every deferred gate is independently satisfied' },
    ],
    productionPromotionAllowed: false,
  }
  return { ...body, scorecardDigest: canonicalSha256(body) }
}

export function verifyExperimentScorecard(scorecard: ExperimentScorecard): boolean {
  return DIGEST.test(scorecard.scorecardDigest) && bodyDigest(scorecard, 'scorecardDigest') === scorecard.scorecardDigest && scorecard.productionPromotionAllowed === false
}
