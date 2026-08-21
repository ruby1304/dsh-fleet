import { createHash } from 'node:crypto'
import { canonicalSha256 } from './delivery.ts'
import {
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
export const MINIMUM_SHADOW_DURATION_MS = 7 * 24 * 60 * 60 * 1000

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
  schedule: ShadowScheduleItem[]
  scheduleDigest: string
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

const DIGEST = /^[a-f0-9]{64}$/
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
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
    return { status: 'available', value: { count: values.reduce((sum, item) => sum + (item.status === 'available' ? item.value.count : 0), 0) }, sourceRef: 'record://shadow-observations' }
  }
  if (values.length > 0 && values.every(item => item.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'all-observations-not-applicable' }
  return { status: 'unavailable', reasonCode: values.length === 0 ? 'no-observations' : 'one-or-more-observations-unavailable' }
}

function aggregateUsage(values: UsageMeasurement[]): UsageMeasurement {
  if (values.length > 0 && values.every(item => item.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'no-model-invocation' }
  if (values.length === 0 || !values.every(item => item.status === 'available')) return { status: 'unavailable', reasonCode: values.length === 0 ? 'no-observations' : 'one-or-more-observations-unavailable' }
  return {
    status: 'available',
    value: values.reduce((sum, item) => item.status === 'available' ? {
      inputTokens: sum.inputTokens + item.value.inputTokens,
      cachedInputTokens: sum.cachedInputTokens + item.value.cachedInputTokens,
      outputTokens: sum.outputTokens + item.value.outputTokens,
    } : sum, { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }),
    sourceRef: 'record://shadow-observations',
  }
}

function aggregateCost(values: CostMeasurement[]): CostMeasurement {
  if (values.length > 0 && values.every(item => item.status === 'not-applicable')) return { status: 'not-applicable', reasonCode: 'no-billable-provider-call' }
  if (values.length === 0 || !values.every(item => item.status === 'available')) return { status: 'unavailable', reasonCode: values.length === 0 ? 'no-observations' : 'one-or-more-observations-unavailable' }
  const available = values.flatMap(item => item.status === 'available' ? [item.value] : [])
  const currencies = new Set(available.map(item => item.currency))
  if (currencies.size !== 1 || available.some(item => !/^-?[0-9]+$/.test(item.amountMinor))) return { status: 'unavailable', reasonCode: 'cost-units-not-aggregatable' }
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
  const automaticPassed = observations.length > 0 && observations.every(item => item.status === 'passed' && item.hardGatePassed)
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
      { id: 'usage.cost-observed', status: cost.status === 'available' ? 'passed' : 'hold', reason: cost.status === 'available' ? 'cost measurements are available and aggregatable' : `cost status is ${cost.status}` },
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
    schedule,
    scheduleDigest: canonicalSha256(schedule),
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

function observationFor(state: ShadowCampaignState, cycleId: string, record: ExperimentRunRecord): ShadowObservationRef {
  if (!verifyExperimentRunRecord(record)) fail(`RunRecord ${record.runId} digest verification failed`)
  const item = state.campaign.schedule.find(entry => entry.candidateId === record.candidateId && entry.caseId === record.caseId && entry.seed === record.seed)
  if (item === undefined || item.repeatIndex !== record.repeatIndex) fail(`RunRecord ${record.runId} is outside the deterministic schedule`)
  if (record.experimentId !== state.campaign.experimentId || record.suiteDigest !== state.campaign.suiteDigest) fail(`RunRecord ${record.runId} does not reference the campaign suite`)
  if (record.releaseId !== state.campaign.release.releaseId || record.releaseDigest !== state.campaign.release.releaseDigest) fail(`RunRecord ${record.runId} does not reference the frozen Release`)
  const deployment = state.deploymentHistory.at(-1)
  if (deployment === undefined || record.deploymentId !== deployment.deploymentId || record.deploymentDigest !== deployment.deploymentDigest || record.deliveryEnvironment !== deployment.environment) {
    fail(`RunRecord ${record.runId} does not reference the current Deployment revision`)
  }
  assertTruth(record.truth, `RunRecord ${record.runId}.truth`)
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
  const observations = input.runRecords.map(record => observationFor(state, input.cycleId, record))
    .sort((left, right) => {
      const leftOrdinal = state.campaign.schedule.find(item => item.scheduleKey === left.scheduleKey)?.ordinal ?? 0
      const rightOrdinal = state.campaign.schedule.find(item => item.scheduleKey === right.scheduleKey)?.ordinal ?? 0
      return leftOrdinal - rightOrdinal
    })
  const combinationKeys = observations.map(item => item.scheduleKey)
  if (new Set(combinationKeys).size !== combinationKeys.length) fail('cycle contains duplicate candidate/case/seed observations')
  const deployment = state.deploymentHistory.at(-1)
  if (deployment === undefined) fail('campaign has no Deployment revision')
  const existing = state.cycles.find(cycle => cycle.cycleId === input.cycleId || cycle.sequence === input.sequence)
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
    if (existing.cycleDigest === proposed.cycleDigest) return state
    fail('cycle replay conflicts with an append-only cycle')
  }
  if (input.sequence !== state.cycles.length + 1) fail('cycle sequence is out of order')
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
  if (deployment.deploymentDigest === previous.deploymentDigest) return state
  if (deployment.deploymentId !== previous.deploymentId || deployment.releaseId !== state.campaign.release.releaseId || deployment.releaseDigest !== state.campaign.release.releaseDigest) {
    fail('Deployment revision does not preserve frozen Release identity')
  }
  if (deployment.revision !== previous.revision + 1) fail('Deployment revision is out of order')
  if (Date.parse(observedAt) < Date.parse(state.updatedAt)) fail('Deployment revision observedAt is older than the checkpoint')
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

function assertMeasurement(value: unknown, field: string): void {
  assertExactKeys(value, field, ['status'], ['value', 'sourceRef', 'reasonCode'])
  if (value.status === 'available') {
    if (!Object.hasOwn(value, 'value') || typeof value.sourceRef !== 'string') fail(`${field} available measurement is incomplete`)
  } else if ((value.status === 'unavailable' || value.status === 'not-applicable') && typeof value.reasonCode === 'string') {
    return
  } else {
    fail(`${field} status is invalid`)
  }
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

export function assertShadowCampaignState(value: unknown): asserts value is ShadowCampaignState {
  assertExactKeys(value, 'state', ['schemaVersion', 'campaign', 'deploymentHistory', 'cycles', 'partialScorecard', 'stateRevision', 'previousStateDigest', 'updatedAt', 'stateDigest'])
  if (value.schemaVersion !== SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION) fail('state schemaVersion is unsupported')
  assertDigest(value.stateDigest, 'state.stateDigest')
  if (bodyDigest(value as unknown as ShadowCampaignState, 'stateDigest') !== value.stateDigest) fail('state digest verification failed')
  const findings = scanSanitizedPayload(value)
  if (findings.length > 0) fail(`state redaction rejected at ${findings[0]?.path ?? '$'}`)
  const state = value as unknown as ShadowCampaignState
  assertExactKeys(state.campaign, 'campaign', ['campaignId', 'windowId', 'createdAt', 'minimumDurationMs', 'plannedCycleCount', 'truth', 'release', 'experimentId', 'suiteDigest', 'orderSeed', 'schedule', 'scheduleDigest', 'campaignDigest'])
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
  assertSchedule(state.campaign.schedule, state.campaign)
  if (canonicalSha256(state.campaign.schedule) !== state.campaign.scheduleDigest) fail('campaign schedule digest verification failed')
  if (bodyDigest(state.campaign, 'campaignDigest') !== state.campaign.campaignDigest) fail('campaign digest verification failed')
  if (!Array.isArray(state.deploymentHistory) || state.deploymentHistory.length === 0) fail('deploymentHistory must be non-empty')
  state.deploymentHistory.forEach((revision, index) => {
    assertExactKeys(revision, `deploymentHistory[${index}]`, ['sequence', 'deploymentId', 'releaseId', 'releaseDigest', 'deploymentDigest', 'revision', 'environment', 'active', 'observedAt', 'previousRevisionDigest', 'revisionDigest'])
    if (revision.sequence !== index + 1) fail('Deployment history sequence is not contiguous')
    assertNonProductionEnvironment(revision.environment, 'Deployment environment')
    if (revision.active !== false) fail('Shadow campaign cannot contain an active Deployment')
    if (revision.releaseId !== state.campaign.release.releaseId || revision.releaseDigest !== state.campaign.release.releaseDigest) fail('Deployment history does not bind the frozen Release')
    if (revision.previousRevisionDigest !== (index === 0 ? null : state.deploymentHistory[index - 1]?.revisionDigest)) fail('Deployment history digest chain is broken')
    if (bodyDigest(revision, 'revisionDigest') !== revision.revisionDigest) fail('Deployment revision digest verification failed')
  })
  if (!Array.isArray(state.cycles)) fail('cycles must be an array')
  state.cycles.forEach((cycle, index) => {
    assertExactKeys(cycle, `cycles[${index}]`, ['schemaVersion', 'cycleId', 'sequence', 'windowId', 'startedAt', 'observedAt', 'deploymentRevisionDigest', 'expectedRunCount', 'status', 'observations', 'previousCycleDigest', 'cycleDigest'])
    if (cycle.schemaVersion !== SHADOW_CYCLE_SCHEMA_VERSION || cycle.sequence !== index + 1 || cycle.windowId !== state.campaign.windowId) fail('cycle identity is invalid')
    if (cycle.previousCycleDigest !== (index === 0 ? null : state.cycles[index - 1]?.cycleDigest)) fail('cycle digest chain is broken')
    if (!state.deploymentHistory.some(revision => revision.revisionDigest === cycle.deploymentRevisionDigest)) fail('cycle Deployment reference is not closed')
    if (cycle.expectedRunCount !== state.campaign.schedule.length) fail('cycle expectedRunCount drifted')
    if (!Array.isArray(cycle.observations)) fail('cycle observations must be an array')
    const keys = new Set<string>()
    cycle.observations.forEach((observation, observationIndex) => {
      assertExactKeys(observation, `cycles[${index}].observations[${observationIndex}]`, ['observationId', 'sourceRunId', 'recordDigest', 'scheduleKey', 'candidateId', 'caseId', 'seed', 'repeatIndex', 'deliveryEnvironment', 'status', 'hardGatePassed', 'modelInvocations', 'toolCalls', 'usage', 'cost', 'occurredAt', 'observedAt', 'evidenceDigest', 'truth'], ['outputDigest'])
      if (keys.has(observation.scheduleKey)) fail('cycle contains duplicate schedule observations')
      keys.add(observation.scheduleKey)
      const item = state.campaign.schedule.find(entry => entry.scheduleKey === observation.scheduleKey)
      if (item === undefined || item.candidateId !== observation.candidateId || item.caseId !== observation.caseId || item.seed !== observation.seed || item.repeatIndex !== observation.repeatIndex) fail('observation schedule reference is invalid')
      const expectedId = `observation-${canonicalSha256([state.campaign.campaignId, cycle.cycleId, item.scheduleKey, observation.recordDigest]).slice(0, 40)}`
      if (observation.observationId !== expectedId) fail('observation id is not deterministic')
      assertNonProductionEnvironment(observation.deliveryEnvironment, 'observation.deliveryEnvironment')
      assertTruth(observation.truth, 'observation.truth')
      assertMeasurement(observation.modelInvocations, 'observation.modelInvocations')
      assertMeasurement(observation.toolCalls, 'observation.toolCalls')
      assertMeasurement(observation.usage, 'observation.usage')
      assertMeasurement(observation.cost, 'observation.cost')
      assertDigest(observation.recordDigest, 'observation.recordDigest')
      assertDigest(observation.evidenceDigest, 'observation.evidenceDigest')
    })
    if (cycle.status !== (cycle.observations.length === cycle.expectedRunCount ? 'complete' : 'partial')) fail('cycle status does not match observation cardinality')
    if (bodyDigest(cycle, 'cycleDigest') !== cycle.cycleDigest) fail('cycle digest verification failed')
  })
  assertNonNegativeInteger(state.stateRevision, 'state.stateRevision')
  if (state.stateRevision !== state.cycles.length + state.deploymentHistory.length - 1) fail('stateRevision does not match append-only history')
  if (state.previousStateDigest !== null) assertDigest(state.previousStateDigest, 'state.previousStateDigest')
  assertTime(state.updatedAt, 'state.updatedAt')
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
  if (!/^[a-f0-9]{40,64}$/.test(manifest.producer.sourceBaseCommit)) fail('manifest producer sourceBaseCommit is invalid')
  if (!RELATIVE_PATH.test(manifest.producer.implementation.path)) fail('manifest implementation path must be relative')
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
  if (manifest.artifacts.checkpoint.stateDigest !== state.stateDigest || manifest.artifacts.outbox.envelopeDigest !== outbox.envelopeDigest) fail('manifest artifact digests do not close')
  if (manifest.ingressMetadata.campaignId !== state.campaign.campaignId || manifest.ingressMetadata.sequence !== outbox.sequence || manifest.ingressMetadata.idempotencyKey !== outbox.idempotencyKey) fail('manifest ingress metadata does not bind the outbox')
  if (manifest.ingressMetadata.authentication !== 'required-external' || manifest.ingressMetadata.authenticated !== false) fail('manifest cannot claim authenticated ingress')
  if (new Set(manifest.exclusions).size !== SHADOW_OUTBOX_EXCLUSIONS.length || canonicalSha256([...manifest.exclusions].sort()) !== canonicalSha256([...SHADOW_OUTBOX_EXCLUSIONS])) fail('manifest exclusions are incomplete')
}

export function verifyShadowOutboxManifest(value: unknown, files: ShadowOutboxManifestFiles): value is ShadowOutboxManifest {
  try { assertShadowOutboxManifest(value, files); return true } catch { return false }
}
