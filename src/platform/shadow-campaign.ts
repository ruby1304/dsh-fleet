import { createHash } from 'node:crypto'
import { canonicalSha256 } from './delivery.ts'
import {
  RUN_RECORD_SCHEMA_VERSION,
  verifyExperimentRunRecord,
  type ExperimentDataBoundary,
  type ExperimentRunRecord,
  type ExperimentSuite,
  type Measurement,
} from './experiment.ts'
import { scanSanitizedPayload } from './handoff.ts'
import { assertNativeExperimentBundle, type NativeExperimentBundle } from './native-contract.ts'
import { verifyAgentDeployment, type AgentDeployment } from './release-deployment.ts'

export const SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION = 'shadow-campaign-state/v1' as const
export const SHADOW_CYCLE_SCHEMA_VERSION = 'shadow-observation-cycle/v1' as const
export const SHADOW_SCORECARD_SCHEMA_VERSION = 'shadow-partial-scorecard/v1' as const
export const SHADOW_OUTBOX_SCHEMA_VERSION = 'shadow-campaign-outbox/v1' as const
export const SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION = 'shadow-campaign-outbox-manifest/v1' as const
export const SHADOW_CHECKPOINT_TRANSACTION_SCHEMA_VERSION = 'shadow-checkpoint-transaction/v1' as const
export const MINIMUM_SHADOW_DURATION_MS = 7 * 24 * 60 * 60 * 1000
export const SHADOW_CAMPAIGN_PROJECT = 'dsh-fleet' as const
export const SHADOW_CAMPAIGN_IMPLEMENTATION_PATH = 'src/platform/shadow-campaign.ts' as const
export const SHADOW_CAMPAIGN_CHECKPOINT_PATH = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-checkpoint.json' as const
export const SHADOW_CAMPAIGN_OUTBOX_PATH = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox.json' as const
export const SHADOW_CAMPAIGN_MANIFEST_PATH = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json' as const
export const SHADOW_CAMPAIGN_TRANSACTION_PATH = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-transaction.json' as const

export const SHADOW_OUTBOX_EXCLUSIONS = [
  'absolute-user-paths',
  'business-content',
  'credentials',
  'ingress-endpoint',
  'live-runtime-state',
  'production-promotion',
  'raw-prompts',
  'raw-responses',
] as const

type NonProductionEnvironment = 'dev' | 'eval' | 'shadow'
type CountMeasurement = Measurement<{ count: number }>
type UsageMeasurement = Measurement<{ inputTokens: number; cachedInputTokens: number; outputTokens: number }>
type CostMeasurement = Measurement<{ amountMinor: string; currency: string }>

export interface ShadowReleaseIdentity {
  releaseId: string
  releaseDigest: string
  sourceSha256: string
}

export interface ShadowScheduleItem {
  ordinal: number
  candidateId: string
  caseId: string
  seed: number
  repeatIndex: number
  scheduleKey: string
}

export interface ShadowRunContract {
  scheduleKey: string
  candidateId: string
  variant: string
  releaseId: string
  releaseDigest: string
  caseId: string
  fixtureId: string
  fixtureDigest: string
  dataBoundary: ExperimentDataBoundary
  seed: number
  repeatIndex: number
  expectedOutputDigest: string
}

export interface ShadowCampaignSpec {
  campaignId: string
  windowId: string
  createdAt: string
  minimumDurationMs: number
  plannedCycleCount: number
  truth: {
    live: false
    recorded: true
    simulated: boolean
    basis: ExperimentDataBoundary
  }
  release: ShadowReleaseIdentity
  experimentId: string
  suiteDigest: string
  orderSeed: number
  modelInvocationAllowed: boolean
  schedule: ShadowScheduleItem[]
  scheduleDigest: string
  runContracts: ShadowRunContract[]
  runContractsDigest: string
  campaignDigest: string
}

export interface ShadowDeploymentRevision {
  sequence: number
  deploymentId: string
  releaseId: string
  releaseDigest: string
  deploymentDigest: string
  revision: number
  environment: NonProductionEnvironment
  active: false
  observedAt: string
  previousRevisionDigest: string | null
  revisionDigest: string
}

export interface ShadowObservationRef {
  observationId: string
  sourceRunId: string
  recordDigest: string
  scheduleKey: string
  candidateId: string
  caseId: string
  seed: number
  repeatIndex: number
  deliveryEnvironment: NonProductionEnvironment
  status: 'passed' | 'failed'
  hardGatePassed: boolean
  outputDigest?: string
  modelInvocations: CountMeasurement
  toolCalls: Measurement<{ count: number; names: string[] }>
  usage: UsageMeasurement
  cost: CostMeasurement
  occurredAt: string
  observedAt: string
  evidenceDigest: string
  truth: {
    live: false
    recorded: true
    simulated: boolean
    basis: ExperimentDataBoundary
  }
}

export interface ShadowObservationCycle {
  schemaVersion: typeof SHADOW_CYCLE_SCHEMA_VERSION
  cycleId: string
  sequence: number
  windowId: string
  startedAt: string
  observedAt: string
  deploymentRevisionDigest: string
  expectedRunCount: number
  status: 'partial' | 'complete'
  observations: ShadowObservationRef[]
  previousCycleDigest: string | null
  cycleDigest: string
}

export interface ShadowPartialScorecard {
  schemaVersion: typeof SHADOW_SCORECARD_SCHEMA_VERSION
  campaignId: string
  stateRevision: number
  createdAt: string
  plannedCycleCount: number
  completedCycleCount: number
  partialCycleCount: number
  expectedRunsPerCycle: number
  observedRunCount: number
  passedRunCount: number
  failedRunCount: number
  scheduleCoverageRate: number
  observedSpanMs: number
  modelInvocations: CountMeasurement
  usage: UsageMeasurement
  cost: CostMeasurement
  humanReview: { status: 'unavailable'; reasonCode: 'independent-review-not-recorded' }
  gates: Array<{ id: string; status: 'passed' | 'hold'; reason: string }>
  productionPromotionAllowed: false
  scorecardDigest: string
}

export interface ShadowCampaignState {
  schemaVersion: typeof SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION
  campaign: ShadowCampaignSpec
  deploymentHistory: ShadowDeploymentRevision[]
  cycles: ShadowObservationCycle[]
  partialScorecard: ShadowPartialScorecard
  stateRevision: number
  previousStateDigest: string | null
  updatedAt: string
  stateDigest: string
}

export interface ShadowCampaignOutbox {
  schemaVersion: typeof SHADOW_OUTBOX_SCHEMA_VERSION
  kind: 'aibaji.shadow-campaign.checkpoint'
  preparedAt: string
  sequence: number
  idempotencyKey: string
  previousEnvelopeDigest: string | null
  sourceIdentity: {
    campaignId: string
    releaseId: string
    releaseDigest: string
    deploymentId: string
    deploymentDigest: string
  }
  payload: {
    stateDigest: string
    partialScorecardDigest: string
    cycleCount: number
    cycleDigests: string[]
  }
  truth: {
    live: false
    recorded: true
    simulated: boolean
    basis: ExperimentDataBoundary
    transferPrepared: true
    authenticatedTransfer: false
  }
  ingress: { authentication: 'required-external'; authenticated: false }
  exclusions: string[]
  envelopeDigest: string
}

export interface ShadowOutboxManifest {
  schemaVersion: typeof SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION
  createdAt: string
  producer: {
    project: 'dsh-fleet'
    sourceBaseCommit: string
    implementation: { path: string; fileSha256: string }
  }
  artifacts: {
    checkpoint: { path: string; fileSha256: string; stateDigest: string }
    outbox: { path: string; fileSha256: string; envelopeDigest: string }
  }
  ingressMetadata: {
    campaignId: string
    sequence: number
    idempotencyKey: string
    authentication: 'required-external'
    authenticated: false
  }
  exclusions: string[]
  manifestDigest: string
}

export interface ShadowOutboxManifestFiles {
  checkpoint: string | Buffer
  outbox: string | Buffer
  implementation: string | Buffer
}

export interface ShadowCheckpointTransaction {
  schemaVersion: typeof SHADOW_CHECKPOINT_TRANSACTION_SCHEMA_VERSION
  createdAt: string
  generationId: string
  previousTransactionDigest: string | null
  previousArtifacts: {
    checkpointFileSha256: string | null
    outboxFileSha256: string | null
    manifestFileSha256: string | null
  }
  artifacts: {
    checkpoint: {
      path: typeof SHADOW_CAMPAIGN_CHECKPOINT_PATH
      fileSha256: string
      stateDigest: string
      value: ShadowCampaignState
    }
    outbox: {
      path: typeof SHADOW_CAMPAIGN_OUTBOX_PATH
      fileSha256: string
      envelopeDigest: string
      value: ShadowCampaignOutbox
    }
    manifest: {
      path: typeof SHADOW_CAMPAIGN_MANIFEST_PATH
      fileSha256: string
      manifestDigest: string
      value: ShadowOutboxManifest
    }
  }
  transactionDigest: string
}

export interface ShadowCheckpointTransactionInput {
  state: ShadowCampaignState
  outbox: ShadowCampaignOutbox
  manifest: ShadowOutboxManifest
  implementation: string | Buffer
  previousTransactionDigest?: string | null
  previousArtifacts?: ShadowCheckpointTransaction['previousArtifacts']
}

const DIGEST = /^[a-f0-9]{64}$/
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const LOGICAL_REF = /^(?:fixture|state|repo|api|record|runner):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/
const RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[a-zA-Z0-9._/-]+$/

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function fail(message: string): never {
  throw new TypeError(message)
}

function assertId(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !ID.test(value)) fail(`${field} is invalid`)
}

function assertString(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) fail(`${field} must be a bounded non-empty string`)
}

function assertBoolean(value: unknown, field: string): asserts value is boolean {
  if (typeof value !== 'boolean') fail(`${field} must be a boolean`)
}

function assertDigest(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !DIGEST.test(value)) fail(`${field} must be a SHA-256 digest`)
}

function assertTime(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) || !Number.isFinite(Date.parse(value))) {
    fail(`${field} must be a canonical UTC timestamp`)
  }
}

function assertNonNegativeInteger(value: unknown, field: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(`${field} must be a non-negative safe integer`)
}

function assertPositiveInteger(value: unknown, field: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) fail(`${field} must be a positive safe integer`)
}

function assertNonNegativeNumber(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail(`${field} must be a finite non-negative number`)
}

function assertLogicalRef(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !LOGICAL_REF.test(value)) fail(`${field} must be a logical source reference`)
}

function assertDataBoundary(value: unknown, field: string): asserts value is ExperimentDataBoundary {
  if (value !== 'synthetic' && value !== 'frozen-fixture' && value !== 'read-only-fixture') fail(`${field} is invalid`)
}

function assertExactKeys(value: unknown, field: string, required: readonly string[], optional: readonly string[] = []): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${field} must be an object`)
  const keys = Object.keys(value as Record<string, unknown>)
  const allowed = new Set([...required, ...optional])
  const unexpected = keys.find(key => !allowed.has(key))
  if (unexpected !== undefined) fail(`${field} has unknown field ${unexpected}`)
  const missing = required.find(key => !Object.hasOwn(value as object, key))
  if (missing !== undefined) fail(`${field} is missing ${missing}`)
}

function assertNonProductionEnvironment(value: unknown, field: string): asserts value is NonProductionEnvironment {
  if (value !== 'dev' && value !== 'eval' && value !== 'shadow') fail(`${field} must be non-Production`)
}

function assertTruth(value: unknown, field: string): asserts value is ShadowCampaignSpec['truth'] {
  assertExactKeys(value, field, ['live', 'recorded', 'simulated', 'basis'])
  if (value.live !== false || value.recorded !== true) fail(`${field} cannot claim live or unrecorded truth`)
  if (value.basis !== 'synthetic' && value.basis !== 'frozen-fixture' && value.basis !== 'read-only-fixture') fail(`${field}.basis is invalid`)
  if (typeof value.simulated !== 'boolean' || value.simulated !== (value.basis === 'synthetic')) fail(`${field}.simulated does not match basis`)
}

function bodyDigest<T extends object>(value: T, digestKey: keyof T): string {
  const body = clone(value) as Record<string, unknown>
  delete body[digestKey as string]
  return canonicalSha256(body)
}

function hashBytes(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function scheduleFor(suite: ExperimentSuite): ShadowScheduleItem[] {
  return suite.candidates.flatMap(candidate => suite.cases.flatMap(item => suite.seeds.map((seed, index) => ({
    candidateId: candidate.candidateId,
    caseId: item.caseId,
    seed,
    repeatIndex: index + 1,
    scheduleKey: canonicalSha256([suite.suiteDigest, candidate.candidateId, item.caseId, seed]),
    orderKey: canonicalSha256([suite.orderSeed, candidate.candidateId, item.caseId, seed]),
  })))).sort((left, right) => left.orderKey.localeCompare(right.orderKey)).map((item, index) => ({
    ordinal: index + 1,
    candidateId: item.candidateId,
    caseId: item.caseId,
    seed: item.seed,
    repeatIndex: item.repeatIndex,
    scheduleKey: item.scheduleKey,
  }))
}

function runContractsFor(suite: ExperimentSuite, schedule: ShadowScheduleItem[]): ShadowRunContract[] {
  const candidates = new Map(suite.candidates.map(candidate => [candidate.candidateId, candidate]))
  const cases = new Map(suite.cases.map(item => [item.caseId, item]))
  return schedule.map(item => {
    const candidate = candidates.get(item.candidateId)
    const fixture = cases.get(item.caseId)
    const expectedOutputDigest = fixture?.expectedOutputDigests[item.candidateId]
    if (candidate === undefined || fixture === undefined || expectedOutputDigest === undefined) fail('suite schedule does not close its run contract')
    return {
      scheduleKey: item.scheduleKey,
      candidateId: candidate.candidateId,
      variant: candidate.variant,
      releaseId: candidate.releaseId,
      releaseDigest: candidate.releaseDigest,
      caseId: fixture.caseId,
      fixtureId: fixture.fixtureId,
      fixtureDigest: fixture.fixtureDigest,
      dataBoundary: fixture.dataBoundary,
      seed: item.seed,
      repeatIndex: item.repeatIndex,
      expectedOutputDigest,
    }
  })
}

function sealCampaign(input: Omit<ShadowCampaignSpec, 'campaignDigest'>): ShadowCampaignSpec {
  const body = clone(input)
  return { ...body, campaignDigest: canonicalSha256(body) }
}

function sealDeploymentRevision(input: Omit<ShadowDeploymentRevision, 'revisionDigest'>): ShadowDeploymentRevision {
  const body = clone(input)
  return { ...body, revisionDigest: canonicalSha256(body) }
}

function sealCycle(input: Omit<ShadowObservationCycle, 'cycleDigest'>): ShadowObservationCycle {
  const body = clone(input)
  return { ...body, cycleDigest: canonicalSha256(body) }
}

function aggregateCount(values: CountMeasurement[]): CountMeasurement {
  if (values.length > 0 && values.every(item => item.status === 'available')) {
    const count = values.reduce((sum, item) => sum + (item.status === 'available' ? item.value.count : 0), 0)
    if (!Number.isSafeInteger(count)) return { status: 'unavailable', reasonCode: 'aggregate-overflow' }
    return { status: 'available', value: { count }, sourceRef: 'record://shadow-observations' }
  }
  if (values.length > 0 && values.every(item => item.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'all-observations-not-applicable' }
  return { status: 'unavailable', reasonCode: values.length === 0 ? 'no-observations' : 'one-or-more-observations-unavailable' }
}

function aggregateUsage(values: UsageMeasurement[]): UsageMeasurement {
  if (values.length > 0 && values.every(item => item.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'no-model-invocation' }
  if (values.length === 0 || !values.every(item => item.status === 'available')) return { status: 'unavailable', reasonCode: values.length === 0 ? 'no-observations' : 'one-or-more-observations-unavailable' }
  const value = values.reduce((sum, item) => item.status === 'available' ? {
    inputTokens: sum.inputTokens + item.value.inputTokens,
    cachedInputTokens: sum.cachedInputTokens + item.value.cachedInputTokens,
    outputTokens: sum.outputTokens + item.value.outputTokens,
  } : sum, { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 })
  if (![value.inputTokens, value.cachedInputTokens, value.outputTokens].every(Number.isSafeInteger)) {
    return { status: 'unavailable', reasonCode: 'aggregate-overflow' }
  }
  return {
    status: 'available',
    value,
    sourceRef: 'record://shadow-observations',
  }
}

function aggregateCost(values: CostMeasurement[]): CostMeasurement {
  if (values.length > 0 && values.every(item => item.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'no-billable-provider-call' }
  if (values.length === 0 || !values.every(item => item.status === 'available')) return { status: 'unavailable', reasonCode: values.length === 0 ? 'no-observations' : 'one-or-more-observations-unavailable' }
  const available = values.flatMap(item => item.status === 'available' ? [item.value] : [])
  const currencies = new Set(available.map(item => item.currency))
  if (currencies.size !== 1 || available.some(item => !/^(?:0|[1-9][0-9]*)$/.test(item.amountMinor))) return { status: 'unavailable', reasonCode: 'cost-units-not-aggregatable' }
  return {
    status: 'available',
    value: { amountMinor: available.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n).toString(), currency: available[0]?.currency ?? 'UNKNOWN' },
    sourceRef: 'record://shadow-observations',
  }
}

function createPartialScorecard(campaign: ShadowCampaignSpec, cycles: ShadowObservationCycle[], stateRevision: number, createdAt: string): ShadowPartialScorecard {
  const observations = cycles.flatMap(cycle => cycle.observations)
  const completedCycleCount = cycles.filter(cycle => cycle.status === 'complete').length
  const passedRunCount = observations.filter(item => item.status === 'passed').length
  const scheduleKeys = new Set(observations.map(item => item.scheduleKey))
  const observedSpanMs = Math.max(0, Date.parse(createdAt) - Date.parse(campaign.createdAt))
  const modelInvocations = aggregateCount(observations.map(item => item.modelInvocations))
  const usage = aggregateUsage(observations.map(item => item.usage))
  const cost = aggregateCost(observations.map(item => item.cost))
  const contracts = new Map(campaign.runContracts.map(contract => [contract.scheduleKey, contract]))
  const automaticPassed = cycles.length > 0 && cycles.every(cycle => cycle.status === 'complete') && observations.every(item => {
    const contract = contracts.get(item.scheduleKey)
    return contract !== undefined && item.status === 'passed' && item.hardGatePassed && item.outputDigest === contract.expectedOutputDigest
  })
  const modelMeasured = observations.length > 0 && observations.every(item => item.modelInvocations.status === 'available')
  const hasModelInvocation = observations.some(item => item.modelInvocations.status === 'available' && item.modelInvocations.value.count > 0)
  const usageCostPassed = modelMeasured && hasModelInvocation && observations.every(item => {
    if (item.modelInvocations.status !== 'available') return false
    return item.modelInvocations.value.count === 0
      ? item.usage.status === 'not-applicable' && item.cost.status === 'not-applicable'
      : item.usage.status === 'available' && item.cost.status === 'available'
  })
  const cycleCoveragePassed = completedCycleCount >= campaign.plannedCycleCount
  const durationReason = campaign.truth.live
    ? observedSpanMs >= campaign.minimumDurationMs ? 'minimum real Shadow duration observed' : 'minimum real Shadow duration not reached'
    : 'offline fixture observation cannot satisfy real Shadow duration'
  const body: Omit<ShadowPartialScorecard, 'scorecardDigest'> = {
    schemaVersion: SHADOW_SCORECARD_SCHEMA_VERSION,
    campaignId: campaign.campaignId,
    stateRevision,
    createdAt,
    plannedCycleCount: campaign.plannedCycleCount,
    completedCycleCount,
    partialCycleCount: cycles.length - completedCycleCount,
    expectedRunsPerCycle: campaign.schedule.length,
    observedRunCount: observations.length,
    passedRunCount,
    failedRunCount: observations.length - passedRunCount,
    scheduleCoverageRate: campaign.schedule.length === 0 ? 0 : scheduleKeys.size / campaign.schedule.length,
    observedSpanMs,
    modelInvocations,
    usage,
    cost,
    humanReview: { status: 'unavailable', reasonCode: 'independent-review-not-recorded' },
    gates: [
      { id: 'experiment.automatic', status: automaticPassed ? 'passed' : 'hold', reason: automaticPassed ? 'all recorded observations passed deterministic hard gates' : 'one or more deterministic observations are missing or failed' },
      { id: 'campaign.cycle-coverage', status: cycleCoveragePassed ? 'passed' : 'hold', reason: cycleCoveragePassed ? 'planned complete cycle count reached' : `${completedCycleCount}/${campaign.plannedCycleCount} planned cycles complete` },
      { id: 'shadow.duration-7d', status: campaign.truth.live && observedSpanMs >= campaign.minimumDurationMs ? 'passed' : 'hold', reason: durationReason },
      { id: 'usage.cost-observed', status: usageCostPassed ? 'passed' : 'hold', reason: usageCostPassed ? 'required usage and cost measurements are both available' : `usage/cost prerequisites are incomplete (${usage.status}/${cost.status})` },
      { id: 'review.human-blind', status: 'hold', reason: 'independent blind review has not been recorded' },
      { id: 'promotion.production', status: 'hold', reason: 'Production promotion remains forbidden while any prerequisite is on hold' },
    ],
    productionPromotionAllowed: false,
  }
  return { ...body, scorecardDigest: canonicalSha256(body) }
}

function sealState(input: Omit<ShadowCampaignState, 'stateDigest'>): ShadowCampaignState {
  const body = clone(input)
  return { ...body, stateDigest: canonicalSha256(body) }
}

function initialDeployment(bundle: NativeExperimentBundle, observedAt: string): ShadowDeploymentRevision {
  const deployment = bundle.payload.deployment
  if (deployment.environment === 'production') fail('native bundle Deployment must be non-Production')
  return sealDeploymentRevision({
    sequence: 1,
    deploymentId: deployment.deploymentId,
    releaseId: deployment.releaseId,
    releaseDigest: deployment.releaseDigest,
    deploymentDigest: deployment.deploymentDigest,
    revision: deployment.revision,
    environment: deployment.environment,
    active: false,
    observedAt,
    previousRevisionDigest: null,
  })
}

export function createShadowCampaign(bundle: NativeExperimentBundle, input: {
  campaignId: string
  windowId: string
  createdAt: string
  plannedCycleCount: number
  minimumDurationMs?: number
}): ShadowCampaignState {
  assertNativeExperimentBundle(bundle)
  assertId(input.campaignId, 'campaignId')
  assertId(input.windowId, 'windowId')
  assertTime(input.createdAt, 'createdAt')
  if (!Number.isSafeInteger(input.plannedCycleCount) || input.plannedCycleCount < 1) fail('plannedCycleCount must be at least 1')
  const minimumDurationMs = input.minimumDurationMs ?? MINIMUM_SHADOW_DURATION_MS
  if (!Number.isSafeInteger(minimumDurationMs) || minimumDurationMs < MINIMUM_SHADOW_DURATION_MS) fail('minimumDurationMs must be at least seven days')
  const schedule = scheduleFor(bundle.payload.experiment.suite)
  const runContracts = runContractsFor(bundle.payload.experiment.suite, schedule)
  const campaign = sealCampaign({
    campaignId: input.campaignId,
    windowId: input.windowId,
    createdAt: input.createdAt,
    minimumDurationMs,
    plannedCycleCount: input.plannedCycleCount,
    truth: clone(bundle.payload.truth),
    release: {
      releaseId: bundle.payload.release.releaseId,
      releaseDigest: bundle.payload.release.releaseDigest,
      sourceSha256: bundle.payload.release.identity.sourceSha256,
    },
    experimentId: bundle.payload.experiment.suite.experimentId,
    suiteDigest: bundle.payload.experiment.suite.suiteDigest,
    orderSeed: bundle.payload.experiment.suite.orderSeed,
    modelInvocationAllowed: bundle.payload.executor.capabilities.modelInvocation,
    schedule,
    scheduleDigest: canonicalSha256(schedule),
    runContracts,
    runContractsDigest: canonicalSha256(runContracts),
  })
  const deploymentHistory = [initialDeployment(bundle, input.createdAt)]
  const partialScorecard = createPartialScorecard(campaign, [], 0, input.createdAt)
  return sealState({
    schemaVersion: SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION,
    campaign,
    deploymentHistory,
    cycles: [],
    partialScorecard,
    stateRevision: 0,
    previousStateDigest: null,
    updatedAt: input.createdAt,
  })
}

function assertMeasurementEnvelope(value: unknown, field: string): 'available' | 'unavailable' | 'not-applicable' {
  assertExactKeys(value, field, ['status'], ['value', 'sourceRef', 'reasonCode'])
  if (value.status === 'available') {
    assertExactKeys(value, field, ['status', 'value', 'sourceRef'])
    assertLogicalRef(value.sourceRef, `${field}.sourceRef`)
    return 'available'
  }
  if (value.status === 'unavailable' || value.status === 'not-applicable') {
    assertExactKeys(value, field, ['status', 'reasonCode'])
    assertId(value.reasonCode, `${field}.reasonCode`)
    return value.status
  }
  fail(`${field}.status is invalid`)
}

function assertCountMeasurement(value: unknown, field: string): asserts value is CountMeasurement {
  if (assertMeasurementEnvelope(value, field) !== 'available') return
  const measurement = value as { value: unknown }
  assertExactKeys(measurement.value, `${field}.value`, ['count'])
  assertNonNegativeInteger(measurement.value.count, `${field}.value.count`)
}

function assertToolMeasurement(value: unknown, field: string): asserts value is ShadowObservationRef['toolCalls'] {
  if (assertMeasurementEnvelope(value, field) !== 'available') return
  const measurement = value as { value: unknown }
  assertExactKeys(measurement.value, `${field}.value`, ['count', 'names'])
  assertNonNegativeInteger(measurement.value.count, `${field}.value.count`)
  if (!Array.isArray(measurement.value.names)) fail(`${field}.value.names must be an array`)
  measurement.value.names.forEach((name, index) => assertId(name, `${field}.value.names[${index}]`))
  if (new Set(measurement.value.names).size !== measurement.value.names.length) fail(`${field}.value.names must be unique`)
  if (measurement.value.names.length > measurement.value.count) fail(`${field}.value.names cannot exceed call count`)
}

function assertUsageMeasurement(value: unknown, field: string): asserts value is UsageMeasurement {
  if (assertMeasurementEnvelope(value, field) !== 'available') return
  const measurement = value as { value: unknown }
  assertExactKeys(measurement.value, `${field}.value`, ['inputTokens', 'cachedInputTokens', 'outputTokens'])
  assertNonNegativeInteger(measurement.value.inputTokens, `${field}.value.inputTokens`)
  assertNonNegativeInteger(measurement.value.cachedInputTokens, `${field}.value.cachedInputTokens`)
  assertNonNegativeInteger(measurement.value.outputTokens, `${field}.value.outputTokens`)
  if (measurement.value.cachedInputTokens > measurement.value.inputTokens) fail(`${field}.value.cachedInputTokens cannot exceed inputTokens`)
}

function assertCostMeasurement(value: unknown, field: string): asserts value is CostMeasurement {
  if (assertMeasurementEnvelope(value, field) !== 'available') return
  const measurement = value as { value: unknown }
  assertExactKeys(measurement.value, `${field}.value`, ['amountMinor', 'currency'])
  if (typeof measurement.value.amountMinor !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(measurement.value.amountMinor)) fail(`${field}.value.amountMinor must be a non-negative integer string`)
  if (typeof measurement.value.currency !== 'string' || !/^[A-Z]{3}$/.test(measurement.value.currency)) fail(`${field}.value.currency must be an ISO-style uppercase currency`)
}

function assertMeasurementCoherence(input: {
  modelInvocations: CountMeasurement
  usage: UsageMeasurement
  cost: CostMeasurement
}, modelInvocationAllowed: boolean, field: string): void {
  const { modelInvocations, usage, cost } = input
  if (!modelInvocationAllowed && (modelInvocations.status !== 'available' || modelInvocations.value.count !== 0)) {
    fail(`${field} must prove zero model invocations for this campaign`)
  }
  if (modelInvocations.status === 'available') {
    if (modelInvocations.value.count === 0) {
      if (usage.status !== 'not-applicable' || cost.status !== 'not-applicable') fail(`${field} zero model calls require not-applicable usage and cost`)
    } else {
      if (usage.status === 'not-applicable' || cost.status === 'not-applicable') fail(`${field} model calls cannot have not-applicable usage or cost`)
      if (cost.status === 'available' && usage.status !== 'available') fail(`${field} available cost requires available usage`)
    }
  } else if (usage.status === 'available' || cost.status === 'available') {
    fail(`${field} available usage or cost requires an available model invocation count`)
  }
}

function assertRunRecordForCampaign(
  state: ShadowCampaignState,
  record: ExperimentRunRecord,
  deployment: ShadowDeploymentRevision,
  cycleStartedAt: string,
  cycleObservedAt: string,
): ShadowScheduleItem {
  const field = `RunRecord ${String((record as { runId?: unknown }).runId ?? '<unknown>')}`
  assertExactKeys(record, field, [
    'schemaVersion', 'runId', 'experimentId', 'suiteDigest', 'candidateId', 'variant', 'releaseId', 'releaseDigest',
    'deploymentId', 'deploymentDigest', 'deliveryEnvironment', 'caseId', 'fixtureId', 'fixtureDigest', 'dataBoundary',
    'seed', 'repeatIndex', 'truth', 'lifecycle', 'timing', 'status', 'hardGatePassed', 'expectedOutputDigest',
    'modelInvocations', 'toolCalls', 'usage', 'cost', 'evidence', 'recordDigest',
  ], ['outputDigest', 'failure'])
  if (record.schemaVersion !== RUN_RECORD_SCHEMA_VERSION) fail(`${field}.schemaVersion is unsupported`)
  assertId(record.runId, `${field}.runId`)
  assertId(record.experimentId, `${field}.experimentId`)
  assertDigest(record.suiteDigest, `${field}.suiteDigest`)
  assertId(record.candidateId, `${field}.candidateId`)
  assertString(record.variant, `${field}.variant`)
  assertId(record.releaseId, `${field}.releaseId`)
  assertDigest(record.releaseDigest, `${field}.releaseDigest`)
  assertId(record.deploymentId, `${field}.deploymentId`)
  assertDigest(record.deploymentDigest, `${field}.deploymentDigest`)
  assertNonProductionEnvironment(record.deliveryEnvironment, `${field}.deliveryEnvironment`)
  assertId(record.caseId, `${field}.caseId`)
  assertId(record.fixtureId, `${field}.fixtureId`)
  assertDigest(record.fixtureDigest, `${field}.fixtureDigest`)
  assertDataBoundary(record.dataBoundary, `${field}.dataBoundary`)
  assertNonNegativeInteger(record.seed, `${field}.seed`)
  assertPositiveInteger(record.repeatIndex, `${field}.repeatIndex`)
  assertTruth(record.truth, `${field}.truth`)
  assertExactKeys(record.lifecycle, `${field}.lifecycle`, ['state', 'queuedAt', 'startedAt', 'finishedAt', 'occurredAt', 'observedAt'])
  if (record.lifecycle.state !== 'completed' && record.lifecycle.state !== 'failed') fail(`${field}.lifecycle.state is invalid`)
  for (const key of ['queuedAt', 'startedAt', 'finishedAt', 'occurredAt', 'observedAt'] as const) assertTime(record.lifecycle[key], `${field}.lifecycle.${key}`)
  if (Date.parse(record.lifecycle.startedAt) < Date.parse(record.lifecycle.queuedAt) || Date.parse(record.lifecycle.finishedAt) < Date.parse(record.lifecycle.startedAt) ||
    record.lifecycle.occurredAt !== record.lifecycle.finishedAt || Date.parse(record.lifecycle.observedAt) < Date.parse(record.lifecycle.occurredAt)) {
    fail(`${field}.lifecycle timestamps are inconsistent`)
  }
  if (Date.parse(record.lifecycle.occurredAt) < Date.parse(cycleStartedAt) || Date.parse(record.lifecycle.observedAt) > Date.parse(cycleObservedAt)) fail(`${field}.lifecycle falls outside the cycle window`)
  assertExactKeys(record.timing, `${field}.timing`, ['queueWaitMs', 'executionMs', 'endToEndMs'])
  assertNonNegativeNumber(record.timing.queueWaitMs, `${field}.timing.queueWaitMs`)
  assertNonNegativeNumber(record.timing.executionMs, `${field}.timing.executionMs`)
  assertNonNegativeNumber(record.timing.endToEndMs, `${field}.timing.endToEndMs`)
  if (record.timing.endToEndMs + 0.002 < record.timing.queueWaitMs + record.timing.executionMs) fail(`${field}.timing.endToEndMs is shorter than its components`)
  if (record.status !== 'passed' && record.status !== 'failed') fail(`${field}.status is invalid`)
  assertBoolean(record.hardGatePassed, `${field}.hardGatePassed`)
  assertDigest(record.expectedOutputDigest, `${field}.expectedOutputDigest`)
  if (record.outputDigest !== undefined) assertDigest(record.outputDigest, `${field}.outputDigest`)
  assertCountMeasurement(record.modelInvocations, `${field}.modelInvocations`)
  assertToolMeasurement(record.toolCalls, `${field}.toolCalls`)
  assertUsageMeasurement(record.usage, `${field}.usage`)
  assertCostMeasurement(record.cost, `${field}.cost`)
  assertMeasurementCoherence(record, state.campaign.modelInvocationAllowed, `${field}.measurements`)
  if (!Array.isArray(record.evidence)) fail(`${field}.evidence must be an array`)
  record.evidence.forEach((evidence, index) => {
    const evidenceField = `${field}.evidence[${index}]`
    assertExactKeys(evidence, evidenceField, ['type', 'digest', 'occurredAt', 'sourceRef'])
    assertId(evidence.type, `${evidenceField}.type`)
    assertDigest(evidence.digest, `${evidenceField}.digest`)
    assertTime(evidence.occurredAt, `${evidenceField}.occurredAt`)
    assertLogicalRef(evidence.sourceRef, `${evidenceField}.sourceRef`)
  })
  if (record.failure !== undefined) {
    assertExactKeys(record.failure, `${field}.failure`, ['code', 'messageDigest'])
    assertId(record.failure.code, `${field}.failure.code`)
    assertDigest(record.failure.messageDigest, `${field}.failure.messageDigest`)
  }
  if (!verifyExperimentRunRecord(record)) fail(`${field} digest verification failed`)
  const item = state.campaign.schedule.find(entry => entry.candidateId === record.candidateId && entry.caseId === record.caseId && entry.seed === record.seed)
  const contract = item === undefined ? undefined : state.campaign.runContracts.find(entry => entry.scheduleKey === item.scheduleKey)
  if (item === undefined || contract === undefined || item.repeatIndex !== record.repeatIndex) fail(`${field} is outside the deterministic schedule`)
  if (record.experimentId !== state.campaign.experimentId || record.suiteDigest !== state.campaign.suiteDigest) fail(`${field} does not reference the campaign suite`)
  if (record.releaseId !== state.campaign.release.releaseId || record.releaseDigest !== state.campaign.release.releaseDigest) fail(`${field} does not reference the frozen Release`)
  if (record.deploymentId !== deployment.deploymentId || record.deploymentDigest !== deployment.deploymentDigest || record.deliveryEnvironment !== deployment.environment) fail(`${field} does not reference the cycle Deployment revision`)
  if (record.candidateId !== contract.candidateId || record.variant !== contract.variant || record.releaseId !== contract.releaseId || record.releaseDigest !== contract.releaseDigest ||
    record.caseId !== contract.caseId || record.fixtureId !== contract.fixtureId || record.fixtureDigest !== contract.fixtureDigest || record.dataBoundary !== contract.dataBoundary ||
    record.seed !== contract.seed || record.repeatIndex !== contract.repeatIndex || record.expectedOutputDigest !== contract.expectedOutputDigest) {
    fail(`${field} does not match the frozen suite/case contract`)
  }
  if (record.truth.basis !== contract.dataBoundary || record.truth.simulated !== (contract.dataBoundary === 'synthetic') || canonicalSha256(record.truth) !== canonicalSha256(state.campaign.truth)) fail(`${field}.truth does not match the frozen campaign`)
  if (record.status === 'passed' && (!record.hardGatePassed || record.outputDigest !== contract.expectedOutputDigest || record.lifecycle.state !== 'completed' || record.failure !== undefined)) fail(`${field} passed status is not proven by the hard gate`)
  if (record.status === 'failed' && record.hardGatePassed) fail(`${field} failed status cannot pass the hard gate`)
  if (record.lifecycle.state === 'failed' && (record.status !== 'failed' || record.failure === undefined)) fail(`${field} failed lifecycle requires a failure record`)
  return item
}

function observationFor(
  state: ShadowCampaignState,
  cycleId: string,
  record: ExperimentRunRecord,
  deployment: ShadowDeploymentRevision,
  cycleStartedAt: string,
  cycleObservedAt: string,
): ShadowObservationRef {
  const item = assertRunRecordForCampaign(state, record, deployment, cycleStartedAt, cycleObservedAt)
  return {
    observationId: `observation-${canonicalSha256([state.campaign.campaignId, cycleId, item.scheduleKey, record.recordDigest]).slice(0, 40)}`,
    sourceRunId: record.runId,
    recordDigest: record.recordDigest,
    scheduleKey: item.scheduleKey,
    candidateId: record.candidateId,
    caseId: record.caseId,
    seed: record.seed,
    repeatIndex: record.repeatIndex,
    deliveryEnvironment: record.deliveryEnvironment,
    status: record.status,
    hardGatePassed: record.hardGatePassed,
    ...(record.outputDigest === undefined ? {} : { outputDigest: record.outputDigest }),
    modelInvocations: clone(record.modelInvocations),
    toolCalls: clone(record.toolCalls),
    usage: clone(record.usage),
    cost: clone(record.cost),
    occurredAt: record.lifecycle.occurredAt,
    observedAt: record.lifecycle.observedAt,
    evidenceDigest: canonicalSha256(record.evidence),
    truth: clone(record.truth),
  }
}

export function appendShadowCycle(state: ShadowCampaignState, input: {
  cycleId: string
  sequence: number
  startedAt: string
  observedAt: string
  runRecords: ExperimentRunRecord[]
}): ShadowCampaignState {
  assertShadowCampaignState(state)
  assertId(input.cycleId, 'cycleId')
  assertNonNegativeInteger(input.sequence, 'sequence')
  if (input.sequence < 1) fail('sequence must be at least 1')
  assertTime(input.startedAt, 'startedAt')
  assertTime(input.observedAt, 'observedAt')
  if (Date.parse(input.startedAt) > Date.parse(input.observedAt)) fail('cycle observedAt precedes startedAt')
  if (!Array.isArray(input.runRecords) || input.runRecords.length === 0 || input.runRecords.length > state.campaign.schedule.length) fail('cycle runRecords cardinality is invalid')
  const existing = state.cycles.find(cycle => cycle.cycleId === input.cycleId || cycle.sequence === input.sequence)
  if (existing === undefined) {
    const previousSourceRunIds = new Set(state.cycles.flatMap(cycle => cycle.observations.map(observation => observation.sourceRunId)))
    const previousRecordDigests = new Set(state.cycles.flatMap(cycle => cycle.observations.map(observation => observation.recordDigest)))
    if (input.runRecords.some(record => typeof record?.runId === 'string' && previousSourceRunIds.has(record.runId))) fail('cycle contains a duplicate source RunRecord from an earlier cycle')
    if (input.runRecords.some(record => typeof record?.recordDigest === 'string' && previousRecordDigests.has(record.recordDigest))) fail('cycle contains a duplicate record digest from an earlier cycle')
  }
  const deployment = existing === undefined
    ? state.deploymentHistory.at(-1)
    : state.deploymentHistory.find(revision => revision.revisionDigest === existing.deploymentRevisionDigest)
  if (deployment === undefined) fail('campaign has no Deployment revision for the cycle')
  const observations = input.runRecords.map(record => observationFor(state, input.cycleId, record, deployment, input.startedAt, input.observedAt))
    .sort((left, right) => {
      const leftOrdinal = state.campaign.schedule.find(item => item.scheduleKey === left.scheduleKey)?.ordinal ?? 0
      const rightOrdinal = state.campaign.schedule.find(item => item.scheduleKey === right.scheduleKey)?.ordinal ?? 0
      return leftOrdinal - rightOrdinal
    })
  const combinationKeys = observations.map(item => item.scheduleKey)
  if (new Set(combinationKeys).size !== combinationKeys.length) fail('cycle contains duplicate candidate/case/seed observations')
  const proposed = sealCycle({
    schemaVersion: SHADOW_CYCLE_SCHEMA_VERSION,
    cycleId: input.cycleId,
    sequence: input.sequence,
    windowId: state.campaign.windowId,
    startedAt: input.startedAt,
    observedAt: input.observedAt,
    deploymentRevisionDigest: deployment.revisionDigest,
    expectedRunCount: state.campaign.schedule.length,
    status: observations.length === state.campaign.schedule.length ? 'complete' : 'partial',
    observations,
    previousCycleDigest: existing === undefined ? state.cycles.at(-1)?.cycleDigest ?? null : existing.previousCycleDigest,
  })
  if (existing !== undefined) {
    if (existing.status === 'complete' && existing.cycleDigest === proposed.cycleDigest) return state
    fail('cycle replay conflicts with an append-only cycle')
  }
  if (input.sequence !== state.cycles.length + 1) fail('cycle sequence is out of order')
  const previousCycle = state.cycles.at(-1)
  if (previousCycle !== undefined && Date.parse(input.startedAt) < Date.parse(previousCycle.observedAt)) fail('cycle startedAt overlaps an earlier cycle')
  if (Date.parse(input.observedAt) < Date.parse(state.updatedAt)) fail('cycle observedAt is older than the campaign checkpoint')
  const cycles = [...clone(state.cycles), proposed]
  const stateRevision = state.stateRevision + 1
  return sealState({
    schemaVersion: SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION,
    campaign: clone(state.campaign),
    deploymentHistory: clone(state.deploymentHistory),
    cycles,
    partialScorecard: createPartialScorecard(state.campaign, cycles, stateRevision, input.observedAt),
    stateRevision,
    previousStateDigest: state.stateDigest,
    updatedAt: input.observedAt,
  })
}

export function appendShadowDeploymentRevision(state: ShadowCampaignState, deployment: AgentDeployment, observedAt: string): ShadowCampaignState {
  assertShadowCampaignState(state)
  if (!verifyAgentDeployment(deployment)) fail('Deployment digest verification failed')
  assertTime(observedAt, 'observedAt')
  if (deployment.environment === 'production' || deployment.active) fail('Shadow campaign rejects active or Production Deployment revisions')
  const previous = state.deploymentHistory.at(-1)
  if (previous === undefined) fail('campaign has no Deployment revision')
  if (deployment.deploymentDigest === previous.deploymentDigest) {
    if (deployment.deploymentId === previous.deploymentId && deployment.releaseId === previous.releaseId && deployment.releaseDigest === previous.releaseDigest &&
      deployment.revision === previous.revision && deployment.environment === previous.environment && observedAt === previous.observedAt) return state
    fail('Deployment replay conflicts with the recorded revision')
  }
  if (deployment.deploymentId !== previous.deploymentId || deployment.releaseId !== state.campaign.release.releaseId || deployment.releaseDigest !== state.campaign.release.releaseDigest) {
    fail('Deployment revision does not preserve frozen Release identity')
  }
  if (deployment.revision !== previous.revision + 1) fail('Deployment revision is out of order')
  if (Date.parse(observedAt) < Date.parse(state.updatedAt)) fail('Deployment revision observedAt is older than the checkpoint')
  if (Date.parse(observedAt) < Date.parse(deployment.updatedAt)) fail('Deployment revision observedAt predates its source update')
  const next = sealDeploymentRevision({
    sequence: previous.sequence + 1,
    deploymentId: deployment.deploymentId,
    releaseId: deployment.releaseId,
    releaseDigest: deployment.releaseDigest,
    deploymentDigest: deployment.deploymentDigest,
    revision: deployment.revision,
    environment: deployment.environment,
    active: false,
    observedAt,
    previousRevisionDigest: previous.revisionDigest,
  })
  const stateRevision = state.stateRevision + 1
  return sealState({
    schemaVersion: SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION,
    campaign: clone(state.campaign),
    deploymentHistory: [...clone(state.deploymentHistory), next],
    cycles: clone(state.cycles),
    partialScorecard: createPartialScorecard(state.campaign, state.cycles, stateRevision, observedAt),
    stateRevision,
    previousStateDigest: state.stateDigest,
    updatedAt: observedAt,
  })
}

function assertSchedule(schedule: ShadowScheduleItem[], campaign: ShadowCampaignSpec): void {
  if (!Array.isArray(schedule) || schedule.length === 0) fail('campaign schedule must be non-empty')
  schedule.forEach((item, index) => {
    assertExactKeys(item, `schedule[${index}]`, ['ordinal', 'candidateId', 'caseId', 'seed', 'repeatIndex', 'scheduleKey'])
    if (item.ordinal !== index + 1) fail('campaign schedule ordinal is not contiguous')
    assertId(item.candidateId, 'schedule.candidateId')
    assertId(item.caseId, 'schedule.caseId')
    assertNonNegativeInteger(item.seed, 'schedule.seed')
    if (!Number.isSafeInteger(item.repeatIndex) || item.repeatIndex < 1) fail('schedule.repeatIndex is invalid')
    assertDigest(item.scheduleKey, 'schedule.scheduleKey')
    const expected = canonicalSha256([campaign.suiteDigest, item.candidateId, item.caseId, item.seed])
    if (item.scheduleKey !== expected) fail('scheduleKey is not deterministic')
  })
  if (new Set(schedule.map(item => item.scheduleKey)).size !== schedule.length) fail('campaign schedule contains duplicates')
}

function assertRunContracts(contracts: ShadowRunContract[], campaign: ShadowCampaignSpec): void {
  if (!Array.isArray(contracts) || contracts.length !== campaign.schedule.length) fail('campaign runContracts must close the schedule')
  contracts.forEach((contract, index) => {
    const field = `runContracts[${index}]`
    assertExactKeys(contract, field, [
      'scheduleKey', 'candidateId', 'variant', 'releaseId', 'releaseDigest', 'caseId', 'fixtureId', 'fixtureDigest',
      'dataBoundary', 'seed', 'repeatIndex', 'expectedOutputDigest',
    ])
    assertDigest(contract.scheduleKey, `${field}.scheduleKey`)
    assertId(contract.candidateId, `${field}.candidateId`)
    assertString(contract.variant, `${field}.variant`)
    assertId(contract.releaseId, `${field}.releaseId`)
    assertDigest(contract.releaseDigest, `${field}.releaseDigest`)
    assertId(contract.caseId, `${field}.caseId`)
    assertId(contract.fixtureId, `${field}.fixtureId`)
    assertDigest(contract.fixtureDigest, `${field}.fixtureDigest`)
    assertDataBoundary(contract.dataBoundary, `${field}.dataBoundary`)
    assertNonNegativeInteger(contract.seed, `${field}.seed`)
    assertPositiveInteger(contract.repeatIndex, `${field}.repeatIndex`)
    assertDigest(contract.expectedOutputDigest, `${field}.expectedOutputDigest`)
    const schedule = campaign.schedule[index]
    if (schedule === undefined || contract.scheduleKey !== schedule.scheduleKey || contract.candidateId !== schedule.candidateId || contract.caseId !== schedule.caseId ||
      contract.seed !== schedule.seed || contract.repeatIndex !== schedule.repeatIndex) fail(`${field} does not bind its schedule item`)
    if (contract.releaseId !== campaign.release.releaseId || contract.releaseDigest !== campaign.release.releaseDigest) fail(`${field} does not bind the frozen Release`)
  })
  if (new Set(contracts.map(contract => contract.scheduleKey)).size !== contracts.length) fail('campaign runContracts contain duplicates')
}

function assertPartialScorecardShape(value: unknown): asserts value is ShadowPartialScorecard {
  const field = 'partialScorecard'
  assertExactKeys(value, field, [
    'schemaVersion', 'campaignId', 'stateRevision', 'createdAt', 'plannedCycleCount', 'completedCycleCount', 'partialCycleCount',
    'expectedRunsPerCycle', 'observedRunCount', 'passedRunCount', 'failedRunCount', 'scheduleCoverageRate', 'observedSpanMs',
    'modelInvocations', 'usage', 'cost', 'humanReview', 'gates', 'productionPromotionAllowed', 'scorecardDigest',
  ])
  if (value.schemaVersion !== SHADOW_SCORECARD_SCHEMA_VERSION) fail(`${field}.schemaVersion is invalid`)
  assertId(value.campaignId, `${field}.campaignId`)
  for (const key of ['stateRevision', 'plannedCycleCount', 'completedCycleCount', 'partialCycleCount', 'expectedRunsPerCycle', 'observedRunCount', 'passedRunCount', 'failedRunCount', 'observedSpanMs'] as const) {
    assertNonNegativeInteger(value[key], `${field}.${key}`)
  }
  assertTime(value.createdAt, `${field}.createdAt`)
  if (typeof value.scheduleCoverageRate !== 'number' || !Number.isFinite(value.scheduleCoverageRate) || value.scheduleCoverageRate < 0 || value.scheduleCoverageRate > 1) fail(`${field}.scheduleCoverageRate is invalid`)
  assertCountMeasurement(value.modelInvocations, `${field}.modelInvocations`)
  assertUsageMeasurement(value.usage, `${field}.usage`)
  assertCostMeasurement(value.cost, `${field}.cost`)
  assertExactKeys(value.humanReview, `${field}.humanReview`, ['status', 'reasonCode'])
  if (value.humanReview.status !== 'unavailable' || value.humanReview.reasonCode !== 'independent-review-not-recorded') fail(`${field}.humanReview is invalid`)
  if (!Array.isArray(value.gates) || value.gates.length === 0) fail(`${field}.gates must be non-empty`)
  value.gates.forEach((gate, index) => {
    assertExactKeys(gate, `${field}.gates[${index}]`, ['id', 'status', 'reason'])
    assertId(gate.id, `${field}.gates[${index}].id`)
    if (gate.status !== 'passed' && gate.status !== 'hold') fail(`${field}.gates[${index}].status is invalid`)
    assertString(gate.reason, `${field}.gates[${index}].reason`)
  })
  if (new Set(value.gates.map(gate => gate.id)).size !== value.gates.length) fail(`${field}.gates contain duplicate ids`)
  if (value.productionPromotionAllowed !== false) fail(`${field} cannot allow Production promotion`)
  assertDigest(value.scorecardDigest, `${field}.scorecardDigest`)
  if (bodyDigest(value, 'scorecardDigest') !== value.scorecardDigest) fail(`${field}.scorecardDigest verification failed`)
}

export function assertShadowCampaignState(value: unknown): asserts value is ShadowCampaignState {
  assertExactKeys(value, 'state', ['schemaVersion', 'campaign', 'deploymentHistory', 'cycles', 'partialScorecard', 'stateRevision', 'previousStateDigest', 'updatedAt', 'stateDigest'])
  if (value.schemaVersion !== SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION) fail('state schemaVersion is unsupported')
  assertDigest(value.stateDigest, 'state.stateDigest')
  if (bodyDigest(value as unknown as ShadowCampaignState, 'stateDigest') !== value.stateDigest) fail('state digest verification failed')
  const findings = scanSanitizedPayload(value)
  if (findings.length > 0) fail(`state redaction rejected at ${findings[0]?.path ?? '$'}`)
  const state = value as unknown as ShadowCampaignState
  assertExactKeys(state.campaign, 'campaign', [
    'campaignId', 'windowId', 'createdAt', 'minimumDurationMs', 'plannedCycleCount', 'truth', 'release', 'experimentId', 'suiteDigest',
    'orderSeed', 'modelInvocationAllowed', 'schedule', 'scheduleDigest', 'runContracts', 'runContractsDigest', 'campaignDigest',
  ])
  assertId(state.campaign.campaignId, 'campaign.campaignId')
  assertId(state.campaign.windowId, 'campaign.windowId')
  assertTime(state.campaign.createdAt, 'campaign.createdAt')
  assertNonNegativeInteger(state.campaign.minimumDurationMs, 'campaign.minimumDurationMs')
  if (state.campaign.minimumDurationMs < MINIMUM_SHADOW_DURATION_MS) fail('campaign minimum duration is below seven days')
  if (!Number.isSafeInteger(state.campaign.plannedCycleCount) || state.campaign.plannedCycleCount < 1) fail('campaign plannedCycleCount is invalid')
  assertTruth(state.campaign.truth, 'campaign.truth')
  assertExactKeys(state.campaign.release, 'campaign.release', ['releaseId', 'releaseDigest', 'sourceSha256'])
  assertId(state.campaign.release.releaseId, 'campaign.release.releaseId')
  assertDigest(state.campaign.release.releaseDigest, 'campaign.release.releaseDigest')
  assertDigest(state.campaign.release.sourceSha256, 'campaign.release.sourceSha256')
  assertId(state.campaign.experimentId, 'campaign.experimentId')
  assertDigest(state.campaign.suiteDigest, 'campaign.suiteDigest')
  assertNonNegativeInteger(state.campaign.orderSeed, 'campaign.orderSeed')
  assertBoolean(state.campaign.modelInvocationAllowed, 'campaign.modelInvocationAllowed')
  assertSchedule(state.campaign.schedule, state.campaign)
  assertDigest(state.campaign.scheduleDigest, 'campaign.scheduleDigest')
  if (canonicalSha256(state.campaign.schedule) !== state.campaign.scheduleDigest) fail('campaign schedule digest verification failed')
  assertRunContracts(state.campaign.runContracts, state.campaign)
  assertDigest(state.campaign.runContractsDigest, 'campaign.runContractsDigest')
  if (canonicalSha256(state.campaign.runContracts) !== state.campaign.runContractsDigest) fail('campaign runContracts digest verification failed')
  assertDigest(state.campaign.campaignDigest, 'campaign.campaignDigest')
  if (bodyDigest(state.campaign, 'campaignDigest') !== state.campaign.campaignDigest) fail('campaign digest verification failed')
  if (!Array.isArray(state.deploymentHistory) || state.deploymentHistory.length === 0) fail('deploymentHistory must be non-empty')
  const deploymentDigests = new Set<string>()
  state.deploymentHistory.forEach((revision, index) => {
    const field = `deploymentHistory[${index}]`
    assertExactKeys(revision, field, ['sequence', 'deploymentId', 'releaseId', 'releaseDigest', 'deploymentDigest', 'revision', 'environment', 'active', 'observedAt', 'previousRevisionDigest', 'revisionDigest'])
    if (revision.sequence !== index + 1) fail('Deployment history sequence is not contiguous')
    assertId(revision.deploymentId, `${field}.deploymentId`)
    assertId(revision.releaseId, `${field}.releaseId`)
    assertDigest(revision.releaseDigest, `${field}.releaseDigest`)
    assertDigest(revision.deploymentDigest, `${field}.deploymentDigest`)
    assertNonNegativeInteger(revision.revision, `${field}.revision`)
    assertNonProductionEnvironment(revision.environment, `${field}.environment`)
    if (revision.active !== false) fail('Shadow campaign cannot contain an active Deployment')
    assertTime(revision.observedAt, `${field}.observedAt`)
    assertDigest(revision.revisionDigest, `${field}.revisionDigest`)
    if (revision.releaseId !== state.campaign.release.releaseId || revision.releaseDigest !== state.campaign.release.releaseDigest) fail('Deployment history does not bind the frozen Release')
    if (revision.previousRevisionDigest !== (index === 0 ? null : state.deploymentHistory[index - 1]?.revisionDigest)) fail('Deployment history digest chain is broken')
    if (revision.previousRevisionDigest !== null) assertDigest(revision.previousRevisionDigest, `${field}.previousRevisionDigest`)
    const previous = state.deploymentHistory[index - 1]
    if (previous !== undefined && (revision.deploymentId !== previous.deploymentId || revision.revision !== previous.revision + 1 || Date.parse(revision.observedAt) < Date.parse(previous.observedAt))) {
      fail('Deployment history ID, revision, or time continuity is broken')
    }
    if (Date.parse(revision.observedAt) < Date.parse(state.campaign.createdAt)) fail('Deployment revision predates the campaign')
    if (deploymentDigests.has(revision.deploymentDigest)) fail('Deployment history reuses a deployment digest')
    deploymentDigests.add(revision.deploymentDigest)
    if (bodyDigest(revision, 'revisionDigest') !== revision.revisionDigest) fail('Deployment revision digest verification failed')
  })
  if (!Array.isArray(state.cycles)) fail('cycles must be an array')
  const sourceRunIds = new Set<string>()
  const recordDigests = new Set<string>()
  const cycleIds = new Set<string>()
  state.cycles.forEach((cycle, index) => {
    const cycleField = `cycles[${index}]`
    assertExactKeys(cycle, cycleField, ['schemaVersion', 'cycleId', 'sequence', 'windowId', 'startedAt', 'observedAt', 'deploymentRevisionDigest', 'expectedRunCount', 'status', 'observations', 'previousCycleDigest', 'cycleDigest'])
    if (cycle.schemaVersion !== SHADOW_CYCLE_SCHEMA_VERSION || cycle.sequence !== index + 1 || cycle.windowId !== state.campaign.windowId) fail('cycle identity is invalid')
    assertId(cycle.cycleId, `${cycleField}.cycleId`)
    if (cycleIds.has(cycle.cycleId)) fail('cycleId is duplicated')
    cycleIds.add(cycle.cycleId)
    assertTime(cycle.startedAt, `${cycleField}.startedAt`)
    assertTime(cycle.observedAt, `${cycleField}.observedAt`)
    if (Date.parse(cycle.startedAt) > Date.parse(cycle.observedAt)) fail('cycle observedAt precedes startedAt')
    const previousCycle = state.cycles[index - 1]
    if (previousCycle !== undefined && Date.parse(cycle.startedAt) < Date.parse(previousCycle.observedAt)) fail('cycle time sequence overlaps')
    if (cycle.previousCycleDigest !== (index === 0 ? null : state.cycles[index - 1]?.cycleDigest)) fail('cycle digest chain is broken')
    if (cycle.previousCycleDigest !== null) assertDigest(cycle.previousCycleDigest, `${cycleField}.previousCycleDigest`)
    assertDigest(cycle.deploymentRevisionDigest, `${cycleField}.deploymentRevisionDigest`)
    const deployment = state.deploymentHistory.find(revision => revision.revisionDigest === cycle.deploymentRevisionDigest)
    if (deployment === undefined) fail('cycle Deployment reference is not closed')
    if (Date.parse(deployment.observedAt) > Date.parse(cycle.startedAt)) fail('cycle predates its Deployment revision')
    if (cycle.expectedRunCount !== state.campaign.schedule.length) fail('cycle expectedRunCount drifted')
    assertPositiveInteger(cycle.expectedRunCount, `${cycleField}.expectedRunCount`)
    if (cycle.status !== 'partial' && cycle.status !== 'complete') fail(`${cycleField}.status is invalid`)
    if (!Array.isArray(cycle.observations) || cycle.observations.length === 0 || cycle.observations.length > cycle.expectedRunCount) fail('cycle observations cardinality is invalid')
    const keys = new Set<string>()
    let previousOrdinal = 0
    cycle.observations.forEach((observation, observationIndex) => {
      const field = `${cycleField}.observations[${observationIndex}]`
      assertExactKeys(observation, field, ['observationId', 'sourceRunId', 'recordDigest', 'scheduleKey', 'candidateId', 'caseId', 'seed', 'repeatIndex', 'deliveryEnvironment', 'status', 'hardGatePassed', 'modelInvocations', 'toolCalls', 'usage', 'cost', 'occurredAt', 'observedAt', 'evidenceDigest', 'truth'], ['outputDigest'])
      assertId(observation.observationId, `${field}.observationId`)
      assertId(observation.sourceRunId, `${field}.sourceRunId`)
      assertDigest(observation.recordDigest, `${field}.recordDigest`)
      assertDigest(observation.scheduleKey, `${field}.scheduleKey`)
      assertId(observation.candidateId, `${field}.candidateId`)
      assertId(observation.caseId, `${field}.caseId`)
      assertNonNegativeInteger(observation.seed, `${field}.seed`)
      assertPositiveInteger(observation.repeatIndex, `${field}.repeatIndex`)
      if (keys.has(observation.scheduleKey)) fail('cycle contains duplicate schedule observations')
      keys.add(observation.scheduleKey)
      const item = state.campaign.schedule.find(entry => entry.scheduleKey === observation.scheduleKey)
      if (item === undefined || item.candidateId !== observation.candidateId || item.caseId !== observation.caseId || item.seed !== observation.seed || item.repeatIndex !== observation.repeatIndex) fail('observation schedule reference is invalid')
      if (item.ordinal <= previousOrdinal) fail('cycle observations are not in deterministic schedule order')
      previousOrdinal = item.ordinal
      const contract = state.campaign.runContracts.find(entry => entry.scheduleKey === item.scheduleKey)
      if (contract === undefined) fail('observation run contract is not closed')
      const expectedId = `observation-${canonicalSha256([state.campaign.campaignId, cycle.cycleId, item.scheduleKey, observation.recordDigest]).slice(0, 40)}`
      if (observation.observationId !== expectedId) fail('observation id is not deterministic')
      assertNonProductionEnvironment(observation.deliveryEnvironment, `${field}.deliveryEnvironment`)
      if (observation.deliveryEnvironment !== deployment.environment) fail('observation environment does not match its Deployment revision')
      if (observation.status !== 'passed' && observation.status !== 'failed') fail(`${field}.status is invalid`)
      assertBoolean(observation.hardGatePassed, `${field}.hardGatePassed`)
      if (observation.outputDigest !== undefined) assertDigest(observation.outputDigest, `${field}.outputDigest`)
      if (observation.status === 'passed' && (!observation.hardGatePassed || observation.outputDigest !== contract.expectedOutputDigest)) fail('passed observation does not prove its hard gate')
      if (observation.status === 'failed' && observation.hardGatePassed) fail('failed observation cannot pass its hard gate')
      assertTruth(observation.truth, `${field}.truth`)
      if (canonicalSha256(observation.truth) !== canonicalSha256(state.campaign.truth)) fail('observation truth does not match the campaign')
      assertCountMeasurement(observation.modelInvocations, `${field}.modelInvocations`)
      assertToolMeasurement(observation.toolCalls, `${field}.toolCalls`)
      assertUsageMeasurement(observation.usage, `${field}.usage`)
      assertCostMeasurement(observation.cost, `${field}.cost`)
      assertMeasurementCoherence(observation, state.campaign.modelInvocationAllowed, `${field}.measurements`)
      assertTime(observation.occurredAt, `${field}.occurredAt`)
      assertTime(observation.observedAt, `${field}.observedAt`)
      if (Date.parse(observation.occurredAt) < Date.parse(cycle.startedAt) || Date.parse(observation.observedAt) < Date.parse(observation.occurredAt) || Date.parse(observation.observedAt) > Date.parse(cycle.observedAt)) fail('observation timestamps are outside the cycle')
      assertDigest(observation.evidenceDigest, `${field}.evidenceDigest`)
      if (sourceRunIds.has(observation.sourceRunId)) fail('campaign reuses a source RunRecord across cycles')
      if (recordDigests.has(observation.recordDigest)) fail('campaign reuses a record digest across cycles')
      sourceRunIds.add(observation.sourceRunId)
      recordDigests.add(observation.recordDigest)
    })
    if (cycle.status !== (cycle.observations.length === cycle.expectedRunCount ? 'complete' : 'partial')) fail('cycle status does not match observation cardinality')
    assertDigest(cycle.cycleDigest, `${cycleField}.cycleDigest`)
    if (bodyDigest(cycle, 'cycleDigest') !== cycle.cycleDigest) fail('cycle digest verification failed')
  })
  assertNonNegativeInteger(state.stateRevision, 'state.stateRevision')
  if (state.stateRevision !== state.cycles.length + state.deploymentHistory.length - 1) fail('stateRevision does not match append-only history')
  if (state.stateRevision === 0 && state.previousStateDigest !== null) fail('initial state cannot have previousStateDigest')
  if (state.stateRevision > 0 && state.previousStateDigest === null) fail('revised state must have previousStateDigest')
  if (state.previousStateDigest !== null) assertDigest(state.previousStateDigest, 'state.previousStateDigest')
  assertTime(state.updatedAt, 'state.updatedAt')
  const latestEventAt = [state.campaign.createdAt, ...state.deploymentHistory.map(item => item.observedAt), ...state.cycles.map(item => item.observedAt)]
    .sort((left, right) => Date.parse(left) - Date.parse(right)).at(-1)
  if (latestEventAt !== state.updatedAt) fail('state.updatedAt does not equal the latest append-only event')
  assertPartialScorecardShape(state.partialScorecard)
  const expectedScorecard = createPartialScorecard(state.campaign, state.cycles, state.stateRevision, state.updatedAt)
  if (canonicalSha256(expectedScorecard) !== canonicalSha256(state.partialScorecard)) fail('partial scorecard verification failed')
}

export function verifyShadowCampaignState(value: unknown): value is ShadowCampaignState {
  try { assertShadowCampaignState(value); return true } catch { return false }
}

export function createShadowCampaignOutbox(state: ShadowCampaignState, previousEnvelopeDigest: string | null = null): ShadowCampaignOutbox {
  assertShadowCampaignState(state)
  if (previousEnvelopeDigest !== null) assertDigest(previousEnvelopeDigest, 'previousEnvelopeDigest')
  const deployment = state.deploymentHistory.at(-1)
  if (deployment === undefined) fail('campaign has no Deployment revision')
  const idempotencyKey = `shadow-${canonicalSha256([state.campaign.campaignId, state.stateRevision, state.stateDigest]).slice(0, 48)}`
  const body: Omit<ShadowCampaignOutbox, 'envelopeDigest'> = {
    schemaVersion: SHADOW_OUTBOX_SCHEMA_VERSION,
    kind: 'aibaji.shadow-campaign.checkpoint',
    preparedAt: state.updatedAt,
    sequence: state.stateRevision,
    idempotencyKey,
    previousEnvelopeDigest,
    sourceIdentity: {
      campaignId: state.campaign.campaignId,
      releaseId: state.campaign.release.releaseId,
      releaseDigest: state.campaign.release.releaseDigest,
      deploymentId: deployment.deploymentId,
      deploymentDigest: deployment.deploymentDigest,
    },
    payload: {
      stateDigest: state.stateDigest,
      partialScorecardDigest: state.partialScorecard.scorecardDigest,
      cycleCount: state.cycles.length,
      cycleDigests: state.cycles.map(cycle => cycle.cycleDigest),
    },
    truth: {
      ...clone(state.campaign.truth),
      transferPrepared: true,
      authenticatedTransfer: false,
    },
    ingress: { authentication: 'required-external', authenticated: false },
    exclusions: [...SHADOW_OUTBOX_EXCLUSIONS],
  }
  return { ...body, envelopeDigest: canonicalSha256(body) }
}

export function assertShadowCampaignOutbox(value: unknown, state: ShadowCampaignState): asserts value is ShadowCampaignOutbox {
  assertShadowCampaignState(state)
  assertExactKeys(value, 'outbox', ['schemaVersion', 'kind', 'preparedAt', 'sequence', 'idempotencyKey', 'previousEnvelopeDigest', 'sourceIdentity', 'payload', 'truth', 'ingress', 'exclusions', 'envelopeDigest'])
  const outbox = value as unknown as ShadowCampaignOutbox
  if (outbox.schemaVersion !== SHADOW_OUTBOX_SCHEMA_VERSION || outbox.kind !== 'aibaji.shadow-campaign.checkpoint') fail('outbox schema or kind is invalid')
  assertTime(outbox.preparedAt, 'outbox.preparedAt')
  assertNonNegativeInteger(outbox.sequence, 'outbox.sequence')
  assertId(outbox.idempotencyKey, 'outbox.idempotencyKey')
  if (outbox.previousEnvelopeDigest !== null) assertDigest(outbox.previousEnvelopeDigest, 'outbox.previousEnvelopeDigest')
  assertExactKeys(outbox.sourceIdentity, 'outbox.sourceIdentity', ['campaignId', 'releaseId', 'releaseDigest', 'deploymentId', 'deploymentDigest'])
  assertId(outbox.sourceIdentity.campaignId, 'outbox.sourceIdentity.campaignId')
  assertId(outbox.sourceIdentity.releaseId, 'outbox.sourceIdentity.releaseId')
  assertDigest(outbox.sourceIdentity.releaseDigest, 'outbox.sourceIdentity.releaseDigest')
  assertId(outbox.sourceIdentity.deploymentId, 'outbox.sourceIdentity.deploymentId')
  assertDigest(outbox.sourceIdentity.deploymentDigest, 'outbox.sourceIdentity.deploymentDigest')
  assertExactKeys(outbox.payload, 'outbox.payload', ['stateDigest', 'partialScorecardDigest', 'cycleCount', 'cycleDigests'])
  assertDigest(outbox.payload.stateDigest, 'outbox.payload.stateDigest')
  assertDigest(outbox.payload.partialScorecardDigest, 'outbox.payload.partialScorecardDigest')
  assertNonNegativeInteger(outbox.payload.cycleCount, 'outbox.payload.cycleCount')
  if (!Array.isArray(outbox.payload.cycleDigests)) fail('outbox.payload.cycleDigests must be an array')
  outbox.payload.cycleDigests.forEach((digest, index) => assertDigest(digest, `outbox.payload.cycleDigests[${index}]`))
  assertExactKeys(outbox.truth, 'outbox.truth', ['live', 'recorded', 'simulated', 'basis', 'transferPrepared', 'authenticatedTransfer'])
  assertTruth({ live: outbox.truth.live, recorded: outbox.truth.recorded, simulated: outbox.truth.simulated, basis: outbox.truth.basis }, 'outbox.truth')
  if (outbox.truth.transferPrepared !== true || outbox.truth.authenticatedTransfer !== false) fail('outbox truth cannot claim authenticated transfer')
  assertExactKeys(outbox.ingress, 'outbox.ingress', ['authentication', 'authenticated'])
  if (outbox.ingress.authentication !== 'required-external' || outbox.ingress.authenticated !== false) fail('outbox ingress is invalid')
  if (!Array.isArray(outbox.exclusions) || !outbox.exclusions.every(item => typeof item === 'string')) fail('outbox exclusions must be strings')
  assertDigest(outbox.envelopeDigest, 'outbox.envelopeDigest')
  if (bodyDigest(outbox, 'envelopeDigest') !== outbox.envelopeDigest) fail('outbox envelope digest verification failed')
  if (scanSanitizedPayload(outbox).length > 0) fail('outbox redaction scan failed')
  const expected = createShadowCampaignOutbox(state, outbox.previousEnvelopeDigest)
  if (canonicalSha256(expected) !== canonicalSha256(outbox)) fail('outbox does not bind the campaign checkpoint')
  if (outbox.ingress.authentication !== 'required-external' || outbox.ingress.authenticated !== false || outbox.truth.authenticatedTransfer !== false) fail('outbox cannot claim authenticated transfer')
}

export function verifyShadowCampaignOutbox(value: unknown, state: ShadowCampaignState): value is ShadowCampaignOutbox {
  try { assertShadowCampaignOutbox(value, state); return true } catch { return false }
}

export function sealShadowOutboxManifest(input: Omit<ShadowOutboxManifest, 'manifestDigest'> | ShadowOutboxManifest): ShadowOutboxManifest {
  const { manifestDigest: _ignored, ...body } = input as ShadowOutboxManifest
  const cloned = clone(body) as Omit<ShadowOutboxManifest, 'manifestDigest'>
  return { ...cloned, manifestDigest: canonicalSha256(cloned) }
}

export function assertShadowOutboxManifest(value: unknown, files: ShadowOutboxManifestFiles): asserts value is ShadowOutboxManifest {
  assertExactKeys(value, 'manifest', ['schemaVersion', 'createdAt', 'producer', 'artifacts', 'ingressMetadata', 'exclusions', 'manifestDigest'])
  const manifest = value as unknown as ShadowOutboxManifest
  if (manifest.schemaVersion !== SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION) fail('manifest schemaVersion is invalid')
  if (bodyDigest(manifest, 'manifestDigest') !== manifest.manifestDigest) fail('manifest digest verification failed')
  if (scanSanitizedPayload(manifest).length > 0) fail('manifest redaction scan failed')
  assertTime(manifest.createdAt, 'manifest.createdAt')
  assertExactKeys(manifest.producer, 'manifest.producer', ['project', 'sourceBaseCommit', 'implementation'])
  if (manifest.producer.project !== SHADOW_CAMPAIGN_PROJECT) fail('manifest producer project is invalid')
  if (!/^[a-f0-9]{40,64}$/.test(manifest.producer.sourceBaseCommit)) fail('manifest producer sourceBaseCommit is invalid')
  assertExactKeys(manifest.producer.implementation, 'manifest.producer.implementation', ['path', 'fileSha256'])
  if (manifest.producer.implementation.path !== SHADOW_CAMPAIGN_IMPLEMENTATION_PATH || !RELATIVE_PATH.test(manifest.producer.implementation.path)) fail('manifest implementation path is invalid')
  assertDigest(manifest.producer.implementation.fileSha256, 'manifest.producer.implementation.fileSha256')
  assertExactKeys(manifest.artifacts, 'manifest.artifacts', ['checkpoint', 'outbox'])
  assertExactKeys(manifest.artifacts.checkpoint, 'manifest.artifacts.checkpoint', ['path', 'fileSha256', 'stateDigest'])
  assertExactKeys(manifest.artifacts.outbox, 'manifest.artifacts.outbox', ['path', 'fileSha256', 'envelopeDigest'])
  if (manifest.artifacts.checkpoint.path !== SHADOW_CAMPAIGN_CHECKPOINT_PATH || manifest.artifacts.outbox.path !== SHADOW_CAMPAIGN_OUTBOX_PATH) fail('manifest artifact paths are not canonical')
  assertDigest(manifest.artifacts.checkpoint.fileSha256, 'manifest.artifacts.checkpoint.fileSha256')
  assertDigest(manifest.artifacts.checkpoint.stateDigest, 'manifest.artifacts.checkpoint.stateDigest')
  assertDigest(manifest.artifacts.outbox.fileSha256, 'manifest.artifacts.outbox.fileSha256')
  assertDigest(manifest.artifacts.outbox.envelopeDigest, 'manifest.artifacts.outbox.envelopeDigest')
  assertExactKeys(manifest.ingressMetadata, 'manifest.ingressMetadata', ['campaignId', 'sequence', 'idempotencyKey', 'authentication', 'authenticated'])
  assertId(manifest.ingressMetadata.campaignId, 'manifest.ingressMetadata.campaignId')
  assertNonNegativeInteger(manifest.ingressMetadata.sequence, 'manifest.ingressMetadata.sequence')
  assertId(manifest.ingressMetadata.idempotencyKey, 'manifest.ingressMetadata.idempotencyKey')
  if (!Array.isArray(manifest.exclusions) || !manifest.exclusions.every(item => typeof item === 'string')) fail('manifest exclusions must be strings')
  if (hashBytes(files.implementation) !== manifest.producer.implementation.fileSha256) fail('manifest implementation SHA does not match')
  if (hashBytes(files.checkpoint) !== manifest.artifacts.checkpoint.fileSha256) fail('manifest checkpoint SHA does not match')
  if (hashBytes(files.outbox) !== manifest.artifacts.outbox.fileSha256) fail('manifest outbox SHA does not match')
  for (const path of [manifest.artifacts.checkpoint.path, manifest.artifacts.outbox.path]) if (!RELATIVE_PATH.test(path)) fail('manifest artifact path must be relative')
  let stateValue: unknown
  let outboxValue: unknown
  try { stateValue = JSON.parse(files.checkpoint.toString()) } catch { fail('checkpoint is not valid JSON') }
  try { outboxValue = JSON.parse(files.outbox.toString()) } catch { fail('outbox is not valid JSON') }
  assertShadowCampaignState(stateValue)
  const state = stateValue as ShadowCampaignState
  assertShadowCampaignOutbox(outboxValue, state)
  const outbox = outboxValue as ShadowCampaignOutbox
  if (manifest.createdAt !== state.updatedAt) fail('manifest createdAt does not bind the checkpoint')
  if (manifest.artifacts.checkpoint.stateDigest !== state.stateDigest || manifest.artifacts.outbox.envelopeDigest !== outbox.envelopeDigest) fail('manifest artifact digests do not close')
  if (manifest.ingressMetadata.campaignId !== state.campaign.campaignId || manifest.ingressMetadata.sequence !== outbox.sequence || manifest.ingressMetadata.idempotencyKey !== outbox.idempotencyKey) fail('manifest ingress metadata does not bind the outbox')
  if (manifest.ingressMetadata.authentication !== 'required-external' || manifest.ingressMetadata.authenticated !== false) fail('manifest cannot claim authenticated ingress')
  if (new Set(manifest.exclusions).size !== SHADOW_OUTBOX_EXCLUSIONS.length || canonicalSha256([...manifest.exclusions].sort()) !== canonicalSha256([...SHADOW_OUTBOX_EXCLUSIONS])) fail('manifest exclusions are incomplete')
}

export function verifyShadowOutboxManifest(value: unknown, files: ShadowOutboxManifestFiles): value is ShadowOutboxManifest {
  try { assertShadowOutboxManifest(value, files); return true } catch { return false }
}

function assertPreviousArtifacts(value: unknown): asserts value is ShadowCheckpointTransaction['previousArtifacts'] {
  assertExactKeys(value, 'transaction.previousArtifacts', ['checkpointFileSha256', 'outboxFileSha256', 'manifestFileSha256'])
  for (const key of ['checkpointFileSha256', 'outboxFileSha256', 'manifestFileSha256'] as const) {
    if (value[key] !== null) assertDigest(value[key], `transaction.previousArtifacts.${key}`)
  }
}

export function createShadowCheckpointTransaction(input: ShadowCheckpointTransactionInput): ShadowCheckpointTransaction {
  assertShadowCampaignState(input.state)
  assertShadowCampaignOutbox(input.outbox, input.state)
  const checkpointText = jsonText(input.state)
  const outboxText = jsonText(input.outbox)
  assertShadowOutboxManifest(input.manifest, {
    checkpoint: checkpointText,
    outbox: outboxText,
    implementation: input.implementation,
  })
  const manifestText = jsonText(input.manifest)
  const previousTransactionDigest = input.previousTransactionDigest ?? null
  if (previousTransactionDigest !== null) assertDigest(previousTransactionDigest, 'previousTransactionDigest')
  const previousArtifacts = input.previousArtifacts ?? {
    checkpointFileSha256: null,
    outboxFileSha256: null,
    manifestFileSha256: null,
  }
  assertPreviousArtifacts(previousArtifacts)
  const generationId = `shadow-generation-${canonicalSha256([
    input.state.stateDigest,
    input.outbox.envelopeDigest,
    input.manifest.manifestDigest,
  ]).slice(0, 48)}`
  const body: Omit<ShadowCheckpointTransaction, 'transactionDigest'> = {
    schemaVersion: SHADOW_CHECKPOINT_TRANSACTION_SCHEMA_VERSION,
    createdAt: input.state.updatedAt,
    generationId,
    previousTransactionDigest,
    previousArtifacts: clone(previousArtifacts),
    artifacts: {
      checkpoint: {
        path: SHADOW_CAMPAIGN_CHECKPOINT_PATH,
        fileSha256: hashBytes(checkpointText),
        stateDigest: input.state.stateDigest,
        value: clone(input.state),
      },
      outbox: {
        path: SHADOW_CAMPAIGN_OUTBOX_PATH,
        fileSha256: hashBytes(outboxText),
        envelopeDigest: input.outbox.envelopeDigest,
        value: clone(input.outbox),
      },
      manifest: {
        path: SHADOW_CAMPAIGN_MANIFEST_PATH,
        fileSha256: hashBytes(manifestText),
        manifestDigest: input.manifest.manifestDigest,
        value: clone(input.manifest),
      },
    },
  }
  return { ...body, transactionDigest: canonicalSha256(body) }
}

export function assertShadowCheckpointTransaction(value: unknown, implementation: string | Buffer): asserts value is ShadowCheckpointTransaction {
  assertExactKeys(value, 'transaction', ['schemaVersion', 'createdAt', 'generationId', 'previousTransactionDigest', 'previousArtifacts', 'artifacts', 'transactionDigest'])
  const transaction = value as unknown as ShadowCheckpointTransaction
  if (transaction.schemaVersion !== SHADOW_CHECKPOINT_TRANSACTION_SCHEMA_VERSION) fail('transaction schemaVersion is invalid')
  assertTime(transaction.createdAt, 'transaction.createdAt')
  assertId(transaction.generationId, 'transaction.generationId')
  if (transaction.previousTransactionDigest !== null) assertDigest(transaction.previousTransactionDigest, 'transaction.previousTransactionDigest')
  assertPreviousArtifacts(transaction.previousArtifacts)
  assertExactKeys(transaction.artifacts, 'transaction.artifacts', ['checkpoint', 'outbox', 'manifest'])
  assertExactKeys(transaction.artifacts.checkpoint, 'transaction.artifacts.checkpoint', ['path', 'fileSha256', 'stateDigest', 'value'])
  assertExactKeys(transaction.artifacts.outbox, 'transaction.artifacts.outbox', ['path', 'fileSha256', 'envelopeDigest', 'value'])
  assertExactKeys(transaction.artifacts.manifest, 'transaction.artifacts.manifest', ['path', 'fileSha256', 'manifestDigest', 'value'])
  if (transaction.artifacts.checkpoint.path !== SHADOW_CAMPAIGN_CHECKPOINT_PATH || transaction.artifacts.outbox.path !== SHADOW_CAMPAIGN_OUTBOX_PATH || transaction.artifacts.manifest.path !== SHADOW_CAMPAIGN_MANIFEST_PATH) {
    fail('transaction artifact paths are not canonical')
  }
  assertDigest(transaction.artifacts.checkpoint.fileSha256, 'transaction.artifacts.checkpoint.fileSha256')
  assertDigest(transaction.artifacts.checkpoint.stateDigest, 'transaction.artifacts.checkpoint.stateDigest')
  assertDigest(transaction.artifacts.outbox.fileSha256, 'transaction.artifacts.outbox.fileSha256')
  assertDigest(transaction.artifacts.outbox.envelopeDigest, 'transaction.artifacts.outbox.envelopeDigest')
  assertDigest(transaction.artifacts.manifest.fileSha256, 'transaction.artifacts.manifest.fileSha256')
  assertDigest(transaction.artifacts.manifest.manifestDigest, 'transaction.artifacts.manifest.manifestDigest')
  assertDigest(transaction.transactionDigest, 'transaction.transactionDigest')
  if (bodyDigest(transaction, 'transactionDigest') !== transaction.transactionDigest) fail('transaction digest verification failed')
  if (scanSanitizedPayload(transaction).length > 0) fail('transaction redaction scan failed')
  const state = transaction.artifacts.checkpoint.value
  const outbox = transaction.artifacts.outbox.value
  const manifest = transaction.artifacts.manifest.value
  assertShadowCampaignState(state)
  assertShadowCampaignOutbox(outbox, state)
  const checkpointText = jsonText(state)
  const outboxText = jsonText(outbox)
  const manifestText = jsonText(manifest)
  assertShadowOutboxManifest(manifest, { checkpoint: checkpointText, outbox: outboxText, implementation })
  if (transaction.artifacts.checkpoint.fileSha256 !== hashBytes(checkpointText) || transaction.artifacts.checkpoint.stateDigest !== state.stateDigest) fail('transaction checkpoint binding is invalid')
  if (transaction.artifacts.outbox.fileSha256 !== hashBytes(outboxText) || transaction.artifacts.outbox.envelopeDigest !== outbox.envelopeDigest) fail('transaction outbox binding is invalid')
  if (transaction.artifacts.manifest.fileSha256 !== hashBytes(manifestText) || transaction.artifacts.manifest.manifestDigest !== manifest.manifestDigest) fail('transaction manifest binding is invalid')
  if (transaction.createdAt !== state.updatedAt) fail('transaction createdAt does not bind the checkpoint')
  const expectedGenerationId = `shadow-generation-${canonicalSha256([state.stateDigest, outbox.envelopeDigest, manifest.manifestDigest]).slice(0, 48)}`
  if (transaction.generationId !== expectedGenerationId) fail('transaction generationId is not deterministic')
}

export function verifyShadowCheckpointTransaction(value: unknown, implementation: string | Buffer): value is ShadowCheckpointTransaction {
  try { assertShadowCheckpointTransaction(value, implementation); return true } catch { return false }
}
