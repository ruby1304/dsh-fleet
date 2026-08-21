import { createHash } from 'node:crypto'
import { canonicalSha256 } from './delivery.ts'
import {
  createExperimentScorecard,
  verifyExperimentRunRecord,
  verifyExperimentScorecard,
  verifyExperimentSuite,
  type ExperimentDataBoundary,
  type ExperimentRunRecord,
  type ExperimentScorecard,
  type ExperimentSuite,
  type Measurement,
} from './experiment.ts'
import { scanSanitizedPayload, type SanitizedEnvelope } from './handoff.ts'
import {
  verifyAgentDeployment,
  verifyImmutableAgentRelease,
  type AgentDeployment,
  type ImmutableAgentRelease,
} from './release-deployment.ts'

export const NATIVE_BUNDLE_SCHEMA_ID = 'https://aibaji.local/schemas/experiment-shadow-loop-native-bundle-1.0.0.json' as const
export const NATIVE_BUNDLE_SCHEMA_VERSION = 'aibaji-experiment-shadow-loop/1.0.0' as const
export const NATIVE_BUNDLE_KIND = 'aibaji.experiment-shadow-loop' as const
export const NATIVE_TRANSFER_MANIFEST_SCHEMA_VERSION = 'aibaji-native-transfer-manifest/1.0.0' as const

export const REQUIRED_NATIVE_TRANSFER_EXCLUSIONS = [
  'absolute-user-paths',
  'business-log-content',
  'credentials',
  'live-runtime-state',
  'production-promotion',
  'raw-prompts',
  'raw-responses',
] as const

type JsonObject = Record<string, unknown>
type CountMeasurement = Measurement<{ count: number }>
type UsageMeasurement = Measurement<{ inputTokens: number; cachedInputTokens: number; outputTokens: number }>
type CostMeasurement = Measurement<{ amountMinor: string; currency: string }>

export type NativeExperimentTruth = {
  live: false
  recorded: true
  simulated: boolean
  basis: ExperimentDataBoundary
}

export type NativeExperimentPayload = {
  bundleSchemaVersion: typeof NATIVE_BUNDLE_SCHEMA_VERSION
  classification: 'sanitized-offline-record'
  truth: NativeExperimentTruth
  executor: {
    executorId: string
    health: { status: 'ready-at-recording' | 'degraded-at-recording'; basis: string; completedRunCount: number }
    capabilities: {
      deterministicReplay: true
      externalNetwork: false
      writes: false
      productionData: false
      modelInvocation: boolean
    }
  }
  release: ImmutableAgentRelease
  deployment: AgentDeployment
  experiment: { suite: ExperimentSuite; runRecords: ExperimentRunRecord[]; scorecard: ExperimentScorecard }
  usageCost: { modelInvocations: CountMeasurement; usage: UsageMeasurement; cost: CostMeasurement }
  blockers: Array<{ id: string; status: 'blocked' | 'deferred'; reason: string }>
  evidence: Array<{ type: string; digest: string; occurredAt: string; sourceRef: string }>
}

export type NativeExperimentBundle = SanitizedEnvelope<NativeExperimentPayload>

export type NativeTransferManifest = {
  schemaVersion: typeof NATIVE_TRANSFER_MANIFEST_SCHEMA_VERSION
  createdAt: string
  producer: {
    project: string
    branch: string
    bundleSourceCommit: string
    contractImplementation: { path: string; fileSha256: string }
  }
  sourceIdentity: {
    releaseId: string
    releaseDigest: string
    sourceSha256: string
    deploymentId: string
    deploymentDigest: string
    experimentId: string
    suiteDigest: string
  }
  artifacts: {
    nativeBundle: {
      path: string
      fileSha256: string
      payloadDigest: string
      envelopeSchemaVersion: 'sanitized-envelope/v1'
      bundleSchemaVersion: typeof NATIVE_BUNDLE_SCHEMA_VERSION
      kind: typeof NATIVE_BUNDLE_KIND
      runCount: number
    }
    schema: { path: string; fileSha256: string; schemaId: typeof NATIVE_BUNDLE_SCHEMA_ID }
    legacyCompatibility: { path: string; fileSha256: string; status: 'incompatible'; importable: false }
  }
  exclusions: string[]
  manifestDigest: string
}

export type NativeTransferFiles = {
  nativeBundle: string | Buffer
  schema: string | Buffer
  validatorImplementation: string | Buffer
  legacyCompatibility: string | Buffer
}

export class NativeContractError extends TypeError {
  constructor(readonly path: string, readonly reason: string) {
    super(`${path}: ${reason}`)
    this.name = 'NativeContractError'
  }
}

const DIGEST = /^[a-f0-9]{64}$/
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const LOGICAL_REF = /^(?:fixture|state|repo|api|record|runner):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/
const RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[a-zA-Z0-9._/-]+$/

function fail(path: string, reason: string): never {
  throw new NativeContractError(path, reason)
}

function objectAt(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'must be an object')
  const result = value as JsonObject
  const allowed = new Set([...required, ...optional])
  const unknown = Object.keys(result).filter(key => !allowed.has(key))
  if (unknown.length > 0) fail(path, `unknown field ${unknown[0]}`)
  const missing = required.filter(key => !Object.hasOwn(result, key))
  if (missing.length > 0) fail(path, `missing field ${missing[0]}`)
  return result
}

function dynamicObjectAt(value: unknown, path: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, 'must be an object')
  return value as JsonObject
}

function arrayAt(value: unknown, path: string, minimum = 0): unknown[] {
  if (!Array.isArray(value) || value.length < minimum) fail(path, `must be an array with at least ${minimum} item(s)`)
  return value
}

function stringAt(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) fail(path, 'must be a non-empty string')
  return value
}

function booleanAt(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'must be a boolean')
  return value
}

function numberAt(value: unknown, path: string, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (integer && !Number.isSafeInteger(value))) {
    fail(path, integer ? 'must be a non-negative safe integer' : 'must be a non-negative finite number')
  }
  return value
}

function literalAt<T extends string | number | boolean>(value: unknown, path: string, expected: T): T {
  if (value !== expected) fail(path, `must equal ${String(expected)}`)
  return expected
}

function enumAt<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) fail(path, `must be one of ${allowed.join(', ')}`)
  return value as T
}

function digestAt(value: unknown, path: string): string {
  const result = stringAt(value, path)
  if (!DIGEST.test(result)) fail(path, 'must be a lowercase SHA-256 digest')
  return result
}

function idAt(value: unknown, path: string): string {
  const result = stringAt(value, path)
  if (!ID.test(result)) fail(path, 'must be a bounded identifier')
  return result
}

function isoAt(value: unknown, path: string): string {
  const result = stringAt(value, path)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(result) || !Number.isFinite(Date.parse(result))) {
    fail(path, 'must be a canonical UTC timestamp')
  }
  return result
}

function relativePathAt(value: unknown, path: string): string {
  const result = stringAt(value, path)
  if (!RELATIVE_PATH.test(result)) fail(path, 'must be a bounded relative path')
  return result
}

function assertEvidence(value: unknown, path: string): void {
  const item = objectAt(value, path, ['type', 'digest', 'occurredAt', 'sourceRef'])
  if (!/^[a-z][a-z0-9.-]{1,63}$/.test(stringAt(item.type, `${path}.type`))) fail(`${path}.type`, 'is invalid')
  digestAt(item.digest, `${path}.digest`)
  isoAt(item.occurredAt, `${path}.occurredAt`)
  const sourceRef = stringAt(item.sourceRef, `${path}.sourceRef`)
  if (!LOGICAL_REF.test(sourceRef) || sourceRef.includes('..')) fail(`${path}.sourceRef`, 'must be a bounded logical reference')
}

function assertTruth(value: unknown, path: string): void {
  const truth = objectAt(value, path, ['live', 'recorded', 'simulated', 'basis'])
  literalAt(truth.live, `${path}.live`, false)
  literalAt(truth.recorded, `${path}.recorded`, true)
  const simulated = booleanAt(truth.simulated, `${path}.simulated`)
  const basis = enumAt(truth.basis, `${path}.basis`, ['synthetic', 'frozen-fixture', 'read-only-fixture'] as const)
  if (simulated !== (basis === 'synthetic')) fail(path, 'simulated must agree with basis')
}

type MeasurementShape = 'count' | 'tool-run' | 'usage' | 'cost'

function assertMeasurement(value: unknown, path: string, shape: MeasurementShape): void {
  const base = objectAt(value, path, ['status'], ['value', 'sourceRef', 'reasonCode'])
  const status = enumAt(base.status, `${path}.status`, ['available', 'unavailable', 'not-applicable'] as const)
  if (status === 'available') {
    objectAt(value, path, ['status', 'value', 'sourceRef'])
    const sourceRef = stringAt(base.sourceRef, `${path}.sourceRef`)
    if (!/^(?:provider|runner|fixture|record):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(sourceRef)) fail(`${path}.sourceRef`, 'is invalid')
    if (shape === 'count') {
      const item = objectAt(base.value, `${path}.value`, ['count'])
      numberAt(item.count, `${path}.value.count`, true)
    } else if (shape === 'tool-run') {
      const item = objectAt(base.value, `${path}.value`, ['count', 'names'])
      numberAt(item.count, `${path}.value.count`, true)
      arrayAt(item.names, `${path}.value.names`).forEach((name, index) => stringAt(name, `${path}.value.names[${index}]`))
    } else if (shape === 'usage') {
      const item = objectAt(base.value, `${path}.value`, ['inputTokens', 'cachedInputTokens', 'outputTokens'])
      numberAt(item.inputTokens, `${path}.value.inputTokens`, true)
      numberAt(item.cachedInputTokens, `${path}.value.cachedInputTokens`, true)
      numberAt(item.outputTokens, `${path}.value.outputTokens`, true)
    } else {
      const item = objectAt(base.value, `${path}.value`, ['amountMinor', 'currency'])
      if (!/^-?[0-9]+$/.test(stringAt(item.amountMinor, `${path}.value.amountMinor`))) fail(`${path}.value.amountMinor`, 'must be an integer string')
      if (!/^[A-Z][A-Z0-9]{2,11}$/.test(stringAt(item.currency, `${path}.value.currency`))) fail(`${path}.value.currency`, 'is invalid')
    }
  } else {
    objectAt(value, path, ['status', 'reasonCode'])
    if (!/^[a-z][a-z0-9-]{2,127}$/.test(stringAt(base.reasonCode, `${path}.reasonCode`))) fail(`${path}.reasonCode`, 'is invalid')
  }
}

function assertRelease(value: unknown, path: string): void {
  const release = objectAt(value, path, [
    'schemaVersion', 'releaseId', 'agentId', 'version', 'policyVersion', 'createdAt', 'sourceRevision', 'identity', 'artifacts', 'releaseDigest',
  ])
  literalAt(release.schemaVersion, `${path}.schemaVersion`, 'agent-release/v1')
  idAt(release.releaseId, `${path}.releaseId`)
  idAt(release.agentId, `${path}.agentId`)
  stringAt(release.version, `${path}.version`)
  literalAt(release.policyVersion, `${path}.policyVersion`, 'agent-delivery/v1')
  isoAt(release.createdAt, `${path}.createdAt`)
  if (!/^[a-f0-9]{40,64}$/.test(stringAt(release.sourceRevision, `${path}.sourceRevision`))) fail(`${path}.sourceRevision`, 'must be a Git revision')
  const identity = objectAt(release.identity, `${path}.identity`, [
    'sourceSha256', 'configSha256', 'harnessSha256', 'toolContractSha256', 'toolImplementations', 'runnerKind', 'provider', 'model', 'permissionMode', 'externalNetwork',
  ])
  for (const key of ['sourceSha256', 'configSha256', 'harnessSha256', 'toolContractSha256'] as const) digestAt(identity[key], `${path}.identity.${key}`)
  arrayAt(identity.toolImplementations, `${path}.identity.toolImplementations`, 1).forEach((entry, index) => {
    const item = objectAt(entry, `${path}.identity.toolImplementations[${index}]`, ['name', 'path', 'sha256'])
    idAt(item.name, `${path}.identity.toolImplementations[${index}].name`)
    relativePathAt(item.path, `${path}.identity.toolImplementations[${index}].path`)
    digestAt(item.sha256, `${path}.identity.toolImplementations[${index}].sha256`)
  })
  stringAt(identity.runnerKind, `${path}.identity.runnerKind`)
  stringAt(identity.provider, `${path}.identity.provider`)
  stringAt(identity.model, `${path}.identity.model`)
  literalAt(identity.permissionMode, `${path}.identity.permissionMode`, 'read-only')
  literalAt(identity.externalNetwork, `${path}.identity.externalNetwork`, false)
  arrayAt(release.artifacts, `${path}.artifacts`, 1).forEach((entry, index) => {
    const item = objectAt(entry, `${path}.artifacts[${index}]`, ['kind', 'version', 'path', 'sha256'])
    enumAt(item.kind, `${path}.artifacts[${index}].kind`, ['requirements', 'design', 'evaluation'] as const)
    stringAt(item.version, `${path}.artifacts[${index}].version`)
    relativePathAt(item.path, `${path}.artifacts[${index}].path`)
    digestAt(item.sha256, `${path}.artifacts[${index}].sha256`)
  })
  digestAt(release.releaseDigest, `${path}.releaseDigest`)
}

function assertVerification(value: unknown, path: string): void {
  const item = objectAt(value, path, ['id', 'kind', 'status', 'evidenceSha256', 'recordedAt', 'recordedBy'], ['command', 'note'])
  idAt(item.id, `${path}.id`)
  stringAt(item.kind, `${path}.kind`)
  enumAt(item.status, `${path}.status`, ['passed', 'failed'] as const)
  digestAt(item.evidenceSha256, `${path}.evidenceSha256`)
  isoAt(item.recordedAt, `${path}.recordedAt`)
  stringAt(item.recordedBy, `${path}.recordedBy`)
  if (item.command !== undefined) stringAt(item.command, `${path}.command`)
  if (item.note !== undefined) stringAt(item.note, `${path}.note`)
}

function assertDeploymentGate(value: unknown, path: string): void {
  const item = objectAt(value, path, ['id', 'requiredFrom', 'status', 'reason'], ['evidenceRef'])
  idAt(item.id, `${path}.id`)
  enumAt(item.requiredFrom, `${path}.requiredFrom`, ['eval', 'shadow', 'production'] as const)
  enumAt(item.status, `${path}.status`, ['passed', 'failed', 'pending'] as const)
  stringAt(item.reason, `${path}.reason`)
  if (item.evidenceRef !== undefined) stringAt(item.evidenceRef, `${path}.evidenceRef`)
}

function assertTransition(value: unknown, path: string): void {
  const item = objectAt(value, path, ['at', 'actor', 'action'], ['fromEnvironment', 'toEnvironment', 'noteHash', 'gateSnapshotSha256'])
  isoAt(item.at, `${path}.at`)
  stringAt(item.actor, `${path}.actor`)
  enumAt(item.action, `${path}.action`, ['created', 'superseded', 'verification-recorded', 'promoted', 'promotion-rejected', 'frozen', 'rollback'] as const)
  if (item.fromEnvironment !== undefined) enumAt(item.fromEnvironment, `${path}.fromEnvironment`, ['dev', 'eval', 'shadow'] as const)
  if (item.toEnvironment !== undefined) enumAt(item.toEnvironment, `${path}.toEnvironment`, ['dev', 'eval', 'shadow'] as const)
  if (item.noteHash !== undefined) digestAt(item.noteHash, `${path}.noteHash`)
  if (item.gateSnapshotSha256 !== undefined) digestAt(item.gateSnapshotSha256, `${path}.gateSnapshotSha256`)
}

function assertDeployment(value: unknown, path: string): void {
  const deployment = objectAt(value, path, [
    'schemaVersion', 'deploymentId', 'releaseId', 'releaseDigest', 'agentId', 'policyVersion', 'environment', 'status', 'active', 'revision',
    'createdAt', 'updatedAt', 'verifications', 'gates', 'transitions', 'deploymentDigest',
  ], ['benchmarkRunId', 'probeTaskId', 'frozenReason', 'legacySourceManifestSha256'])
  literalAt(deployment.schemaVersion, `${path}.schemaVersion`, 'agent-deployment/v1')
  idAt(deployment.deploymentId, `${path}.deploymentId`)
  idAt(deployment.releaseId, `${path}.releaseId`)
  digestAt(deployment.releaseDigest, `${path}.releaseDigest`)
  idAt(deployment.agentId, `${path}.agentId`)
  literalAt(deployment.policyVersion, `${path}.policyVersion`, 'agent-delivery/v1')
  enumAt(deployment.environment, `${path}.environment`, ['dev', 'eval', 'shadow'] as const)
  enumAt(deployment.status, `${path}.status`, ['draft', 'trial', 'canary', 'frozen', 'retired'] as const)
  literalAt(deployment.active, `${path}.active`, false)
  if (numberAt(deployment.revision, `${path}.revision`, true) < 1) fail(`${path}.revision`, 'must be at least 1')
  isoAt(deployment.createdAt, `${path}.createdAt`)
  isoAt(deployment.updatedAt, `${path}.updatedAt`)
  arrayAt(deployment.verifications, `${path}.verifications`).forEach((item, index) => assertVerification(item, `${path}.verifications[${index}]`))
  arrayAt(deployment.gates, `${path}.gates`, 1).forEach((item, index) => assertDeploymentGate(item, `${path}.gates[${index}]`))
  arrayAt(deployment.transitions, `${path}.transitions`, 1).forEach((item, index) => assertTransition(item, `${path}.transitions[${index}]`))
  if (deployment.benchmarkRunId !== undefined) idAt(deployment.benchmarkRunId, `${path}.benchmarkRunId`)
  if (deployment.probeTaskId !== undefined) idAt(deployment.probeTaskId, `${path}.probeTaskId`)
  if (deployment.frozenReason !== undefined) stringAt(deployment.frozenReason, `${path}.frozenReason`)
  if (deployment.legacySourceManifestSha256 !== undefined) digestAt(deployment.legacySourceManifestSha256, `${path}.legacySourceManifestSha256`)
  digestAt(deployment.deploymentDigest, `${path}.deploymentDigest`)
}

function assertSuite(value: unknown, path: string): void {
  const suite = objectAt(value, path, ['schemaVersion', 'experimentId', 'orderSeed', 'seeds', 'candidates', 'cases', 'suiteDigest'])
  literalAt(suite.schemaVersion, `${path}.schemaVersion`, 'agent-experiment-suite/v1')
  idAt(suite.experimentId, `${path}.experimentId`)
  numberAt(suite.orderSeed, `${path}.orderSeed`, true)
  arrayAt(suite.seeds, `${path}.seeds`, 3).forEach((seed, index) => numberAt(seed, `${path}.seeds[${index}]`, true))
  arrayAt(suite.candidates, `${path}.candidates`, 1).forEach((entry, index) => {
    const item = objectAt(entry, `${path}.candidates[${index}]`, [
      'candidateId', 'variant', 'implementationDigest', 'releaseId', 'releaseDigest', 'deploymentId', 'deploymentDigest', 'deliveryEnvironment',
    ])
    idAt(item.candidateId, `${path}.candidates[${index}].candidateId`)
    stringAt(item.variant, `${path}.candidates[${index}].variant`)
    digestAt(item.implementationDigest, `${path}.candidates[${index}].implementationDigest`)
    idAt(item.releaseId, `${path}.candidates[${index}].releaseId`)
    digestAt(item.releaseDigest, `${path}.candidates[${index}].releaseDigest`)
    idAt(item.deploymentId, `${path}.candidates[${index}].deploymentId`)
    digestAt(item.deploymentDigest, `${path}.candidates[${index}].deploymentDigest`)
    enumAt(item.deliveryEnvironment, `${path}.candidates[${index}].deliveryEnvironment`, ['dev', 'eval', 'shadow'] as const)
  })
  arrayAt(suite.cases, `${path}.cases`, 2).forEach((entry, index) => {
    const item = objectAt(entry, `${path}.cases[${index}]`, ['caseId', 'fixtureId', 'fixtureDigest', 'dataBoundary', 'expectedOutputDigests'])
    idAt(item.caseId, `${path}.cases[${index}].caseId`)
    idAt(item.fixtureId, `${path}.cases[${index}].fixtureId`)
    digestAt(item.fixtureDigest, `${path}.cases[${index}].fixtureDigest`)
    enumAt(item.dataBoundary, `${path}.cases[${index}].dataBoundary`, ['synthetic', 'frozen-fixture', 'read-only-fixture'] as const)
    const expected = dynamicObjectAt(item.expectedOutputDigests, `${path}.cases[${index}].expectedOutputDigests`)
    if (Object.keys(expected).length === 0) fail(`${path}.cases[${index}].expectedOutputDigests`, 'must not be empty')
    for (const [candidateId, digest] of Object.entries(expected)) {
      idAt(candidateId, `${path}.cases[${index}].expectedOutputDigests key`)
      digestAt(digest, `${path}.cases[${index}].expectedOutputDigests.${candidateId}`)
    }
  })
  digestAt(suite.suiteDigest, `${path}.suiteDigest`)
}

function assertRunRecord(value: unknown, path: string): void {
  const record = objectAt(value, path, [
    'schemaVersion', 'runId', 'experimentId', 'suiteDigest', 'candidateId', 'variant', 'releaseId', 'releaseDigest', 'deploymentId',
    'deploymentDigest', 'deliveryEnvironment', 'caseId', 'fixtureId', 'fixtureDigest', 'dataBoundary', 'seed', 'repeatIndex', 'truth',
    'lifecycle', 'timing', 'status', 'hardGatePassed', 'expectedOutputDigest', 'modelInvocations', 'toolCalls', 'usage', 'cost', 'evidence', 'recordDigest',
  ], ['outputDigest', 'failure'])
  literalAt(record.schemaVersion, `${path}.schemaVersion`, 'experiment-run-record/v1')
  idAt(record.runId, `${path}.runId`)
  idAt(record.experimentId, `${path}.experimentId`)
  digestAt(record.suiteDigest, `${path}.suiteDigest`)
  idAt(record.candidateId, `${path}.candidateId`)
  stringAt(record.variant, `${path}.variant`)
  idAt(record.releaseId, `${path}.releaseId`)
  digestAt(record.releaseDigest, `${path}.releaseDigest`)
  idAt(record.deploymentId, `${path}.deploymentId`)
  digestAt(record.deploymentDigest, `${path}.deploymentDigest`)
  enumAt(record.deliveryEnvironment, `${path}.deliveryEnvironment`, ['dev', 'eval', 'shadow'] as const)
  idAt(record.caseId, `${path}.caseId`)
  idAt(record.fixtureId, `${path}.fixtureId`)
  digestAt(record.fixtureDigest, `${path}.fixtureDigest`)
  enumAt(record.dataBoundary, `${path}.dataBoundary`, ['synthetic', 'frozen-fixture', 'read-only-fixture'] as const)
  numberAt(record.seed, `${path}.seed`, true)
  if (numberAt(record.repeatIndex, `${path}.repeatIndex`, true) < 1) fail(`${path}.repeatIndex`, 'must be at least 1')
  assertTruth(record.truth, `${path}.truth`)
  const lifecycle = objectAt(record.lifecycle, `${path}.lifecycle`, ['state', 'queuedAt', 'startedAt', 'finishedAt', 'occurredAt', 'observedAt'])
  enumAt(lifecycle.state, `${path}.lifecycle.state`, ['completed', 'failed'] as const)
  for (const key of ['queuedAt', 'startedAt', 'finishedAt', 'occurredAt', 'observedAt'] as const) isoAt(lifecycle[key], `${path}.lifecycle.${key}`)
  const timing = objectAt(record.timing, `${path}.timing`, ['queueWaitMs', 'executionMs', 'endToEndMs'])
  for (const key of ['queueWaitMs', 'executionMs', 'endToEndMs'] as const) numberAt(timing[key], `${path}.timing.${key}`)
  enumAt(record.status, `${path}.status`, ['passed', 'failed'] as const)
  booleanAt(record.hardGatePassed, `${path}.hardGatePassed`)
  if (record.outputDigest !== undefined) digestAt(record.outputDigest, `${path}.outputDigest`)
  digestAt(record.expectedOutputDigest, `${path}.expectedOutputDigest`)
  assertMeasurement(record.modelInvocations, `${path}.modelInvocations`, 'count')
  assertMeasurement(record.toolCalls, `${path}.toolCalls`, 'tool-run')
  assertMeasurement(record.usage, `${path}.usage`, 'usage')
  assertMeasurement(record.cost, `${path}.cost`, 'cost')
  arrayAt(record.evidence, `${path}.evidence`).forEach((item, index) => assertEvidence(item, `${path}.evidence[${index}]`))
  if (record.failure !== undefined) {
    const failure = objectAt(record.failure, `${path}.failure`, ['code', 'messageDigest'])
    idAt(failure.code, `${path}.failure.code`)
    digestAt(failure.messageDigest, `${path}.failure.messageDigest`)
  }
  digestAt(record.recordDigest, `${path}.recordDigest`)
}

function assertScorecard(value: unknown, path: string): void {
  const scorecard = objectAt(value, path, [
    'schemaVersion', 'experimentId', 'suiteDigest', 'createdAt', 'runCount', 'candidates', 'gates', 'productionPromotionAllowed', 'scorecardDigest',
  ])
  literalAt(scorecard.schemaVersion, `${path}.schemaVersion`, 'experiment-scorecard/v1')
  idAt(scorecard.experimentId, `${path}.experimentId`)
  digestAt(scorecard.suiteDigest, `${path}.suiteDigest`)
  isoAt(scorecard.createdAt, `${path}.createdAt`)
  numberAt(scorecard.runCount, `${path}.runCount`, true)
  arrayAt(scorecard.candidates, `${path}.candidates`, 1).forEach((entry, index) => {
    const item = objectAt(entry, `${path}.candidates[${index}]`, [
      'candidateId', 'variant', 'runCount', 'passed', 'failed', 'hardGatePassRate', 'deterministicHashStable', 'p50ExecutionMs', 'p95ExecutionMs',
      'modelInvocations', 'toolCalls', 'usage', 'cost',
    ])
    idAt(item.candidateId, `${path}.candidates[${index}].candidateId`)
    stringAt(item.variant, `${path}.candidates[${index}].variant`)
    for (const key of ['runCount', 'passed', 'failed'] as const) numberAt(item[key], `${path}.candidates[${index}].${key}`, true)
    const rate = numberAt(item.hardGatePassRate, `${path}.candidates[${index}].hardGatePassRate`)
    if (rate > 1) fail(`${path}.candidates[${index}].hardGatePassRate`, 'must not exceed 1')
    booleanAt(item.deterministicHashStable, `${path}.candidates[${index}].deterministicHashStable`)
    numberAt(item.p50ExecutionMs, `${path}.candidates[${index}].p50ExecutionMs`)
    numberAt(item.p95ExecutionMs, `${path}.candidates[${index}].p95ExecutionMs`)
    assertMeasurement(item.modelInvocations, `${path}.candidates[${index}].modelInvocations`, 'count')
    assertMeasurement(item.toolCalls, `${path}.candidates[${index}].toolCalls`, 'count')
    assertMeasurement(item.usage, `${path}.candidates[${index}].usage`, 'usage')
    assertMeasurement(item.cost, `${path}.candidates[${index}].cost`, 'cost')
  })
  arrayAt(scorecard.gates, `${path}.gates`, 1).forEach((entry, index) => {
    const item = objectAt(entry, `${path}.gates[${index}]`, ['id', 'status', 'reason'])
    idAt(item.id, `${path}.gates[${index}].id`)
    enumAt(item.status, `${path}.gates[${index}].status`, ['passed', 'blocked', 'deferred'] as const)
    stringAt(item.reason, `${path}.gates[${index}].reason`)
  })
  literalAt(scorecard.productionPromotionAllowed, `${path}.productionPromotionAllowed`, false)
  digestAt(scorecard.scorecardDigest, `${path}.scorecardDigest`)
}

function assertEnvelopeShape(value: unknown): NativeExperimentBundle {
  const envelope = objectAt(value, '$', ['schemaVersion', 'kind', 'occurredAt', 'observedAt', 'payload', 'payloadDigest'])
  literalAt(envelope.schemaVersion, '$.schemaVersion', 'sanitized-envelope/v1')
  literalAt(envelope.kind, '$.kind', NATIVE_BUNDLE_KIND)
  isoAt(envelope.occurredAt, '$.occurredAt')
  isoAt(envelope.observedAt, '$.observedAt')
  digestAt(envelope.payloadDigest, '$.payloadDigest')
  const payload = objectAt(envelope.payload, '$.payload', [
    'bundleSchemaVersion', 'classification', 'truth', 'executor', 'release', 'deployment', 'experiment', 'usageCost', 'blockers', 'evidence',
  ])
  literalAt(payload.bundleSchemaVersion, '$.payload.bundleSchemaVersion', NATIVE_BUNDLE_SCHEMA_VERSION)
  literalAt(payload.classification, '$.payload.classification', 'sanitized-offline-record')
  assertTruth(payload.truth, '$.payload.truth')
  const executor = objectAt(payload.executor, '$.payload.executor', ['executorId', 'health', 'capabilities'])
  idAt(executor.executorId, '$.payload.executor.executorId')
  const health = objectAt(executor.health, '$.payload.executor.health', ['status', 'basis', 'completedRunCount'])
  enumAt(health.status, '$.payload.executor.health.status', ['ready-at-recording', 'degraded-at-recording'] as const)
  stringAt(health.basis, '$.payload.executor.health.basis')
  numberAt(health.completedRunCount, '$.payload.executor.health.completedRunCount', true)
  const capabilities = objectAt(executor.capabilities, '$.payload.executor.capabilities', [
    'deterministicReplay', 'externalNetwork', 'writes', 'productionData', 'modelInvocation',
  ])
  literalAt(capabilities.deterministicReplay, '$.payload.executor.capabilities.deterministicReplay', true)
  literalAt(capabilities.externalNetwork, '$.payload.executor.capabilities.externalNetwork', false)
  literalAt(capabilities.writes, '$.payload.executor.capabilities.writes', false)
  literalAt(capabilities.productionData, '$.payload.executor.capabilities.productionData', false)
  booleanAt(capabilities.modelInvocation, '$.payload.executor.capabilities.modelInvocation')
  assertRelease(payload.release, '$.payload.release')
  assertDeployment(payload.deployment, '$.payload.deployment')
  const experiment = objectAt(payload.experiment, '$.payload.experiment', ['suite', 'runRecords', 'scorecard'])
  assertSuite(experiment.suite, '$.payload.experiment.suite')
  arrayAt(experiment.runRecords, '$.payload.experiment.runRecords', 1).forEach((item, index) => assertRunRecord(item, `$.payload.experiment.runRecords[${index}]`))
  assertScorecard(experiment.scorecard, '$.payload.experiment.scorecard')
  const usageCost = objectAt(payload.usageCost, '$.payload.usageCost', ['modelInvocations', 'usage', 'cost'])
  assertMeasurement(usageCost.modelInvocations, '$.payload.usageCost.modelInvocations', 'count')
  assertMeasurement(usageCost.usage, '$.payload.usageCost.usage', 'usage')
  assertMeasurement(usageCost.cost, '$.payload.usageCost.cost', 'cost')
  arrayAt(payload.blockers, '$.payload.blockers', 1).forEach((entry, index) => {
    const item = objectAt(entry, `$.payload.blockers[${index}]`, ['id', 'status', 'reason'])
    idAt(item.id, `$.payload.blockers[${index}].id`)
    enumAt(item.status, `$.payload.blockers[${index}].status`, ['blocked', 'deferred'] as const)
    stringAt(item.reason, `$.payload.blockers[${index}].reason`)
  })
  arrayAt(payload.evidence, '$.payload.evidence', 1).forEach((item, index) => assertEvidence(item, `$.payload.evidence[${index}]`))
  return value as NativeExperimentBundle
}

function hashBytes(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function canonicalEqual(left: unknown, right: unknown): boolean {
  return canonicalSha256(left) === canonicalSha256(right)
}

function expectedRunId(suiteDigest: string, candidateId: string, caseId: string, seed: number): string {
  return `run-${canonicalSha256([suiteDigest, candidateId, caseId, seed]).slice(0, 32)}`
}

function expectedUsageCost(records: ExperimentRunRecord[]): NativeExperimentPayload['usageCost'] {
  const model = records.map(record => record.modelInvocations)
  const modelInvocations: CountMeasurement = model.every(item => item.status === 'available')
    ? { status: 'available', value: { count: model.reduce((sum, item) => sum + (item.status === 'available' ? item.value.count : 0), 0) }, sourceRef: 'record://experiment-runs' }
    : model.every(item => item.status === 'not-applicable')
      ? { status: 'not-applicable', reasonCode: 'all-runs-not-applicable' }
      : { status: 'unavailable', reasonCode: 'one-or-more-run-measurements-unavailable' }
  const usage = records.map(record => record.usage)
  const usageAggregate: UsageMeasurement = usage.every(item => item.status === 'not-applicable')
    ? { status: 'not-applicable', reasonCode: 'no-model-invocation' }
    : usage.every(item => item.status === 'available')
      ? {
          status: 'available',
          value: usage.reduce((sum, item) => item.status === 'available' ? {
            inputTokens: sum.inputTokens + item.value.inputTokens,
            cachedInputTokens: sum.cachedInputTokens + item.value.cachedInputTokens,
            outputTokens: sum.outputTokens + item.value.outputTokens,
          } : sum, { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }),
          sourceRef: 'record://experiment-runs',
        }
      : { status: 'unavailable', reasonCode: 'one-or-more-run-usage-measurements-unavailable' }
  const costs = records.map(record => record.cost)
  let costAggregate: CostMeasurement
  if (costs.every(item => item.status === 'not-applicable')) {
    costAggregate = { status: 'not-applicable', reasonCode: 'no-billable-provider-call' }
  } else if (costs.every(item => item.status === 'available')) {
    const values = costs.flatMap(item => item.status === 'available' ? [item.value] : [])
    const currencies = new Set(values.map(item => item.currency))
    if (currencies.size === 1 && values.every(item => /^-?[0-9]+$/.test(item.amountMinor))) {
      costAggregate = {
        status: 'available',
        value: { amountMinor: values.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n).toString(), currency: values[0]?.currency ?? 'UNKNOWN' },
        sourceRef: 'record://experiment-runs',
      }
    } else {
      costAggregate = { status: 'unavailable', reasonCode: 'cost-units-not-aggregatable' }
    }
  } else {
    costAggregate = { status: 'unavailable', reasonCode: 'one-or-more-run-cost-measurements-unavailable' }
  }
  return { modelInvocations, usage: usageAggregate, cost: costAggregate }
}

export function assertNativeExperimentBundle(value: unknown): asserts value is NativeExperimentBundle {
  const bundle = assertEnvelopeShape(value)
  const findings = scanSanitizedPayload(bundle)
  if (findings.length > 0) fail(findings[0]?.path ?? '$', findings[0]?.reason ?? 'redaction scan failed')
  if (canonicalSha256(bundle.payload) !== bundle.payloadDigest) fail('$.payloadDigest', 'does not match canonical payload')
  if (Date.parse(bundle.observedAt) < Date.parse(bundle.occurredAt)) fail('$.observedAt', 'must not precede occurredAt')

  const { release, deployment, experiment, executor } = bundle.payload
  if (!verifyImmutableAgentRelease(release)) fail('$.payload.release.releaseDigest', 'release digest verification failed')
  if (!verifyAgentDeployment(deployment)) fail('$.payload.deployment.deploymentDigest', 'deployment digest verification failed')
  if (!verifyExperimentSuite(experiment.suite)) fail('$.payload.experiment.suite.suiteDigest', 'suite digest verification failed')
  if (!verifyExperimentScorecard(experiment.scorecard)) fail('$.payload.experiment.scorecard.scorecardDigest', 'scorecard digest verification failed')

  const implementations = release.identity.toolImplementations ?? []
  const expectedToolContract = canonicalSha256({ externalNetwork: false, writes: false, implementations })
  if (release.identity.toolContractSha256 !== expectedToolContract) fail('$.payload.release.identity.toolContractSha256', 'does not bind the implementation allowlist')
  if (deployment.releaseId !== release.releaseId || deployment.releaseDigest !== release.releaseDigest || deployment.agentId !== release.agentId) {
    fail('$.payload.deployment', 'does not reference the bundled release')
  }
  if (deployment.policyVersion !== release.policyVersion) fail('$.payload.deployment.policyVersion', 'does not match release policyVersion')
  const expectedStatus = deployment.environment === 'dev' ? 'draft' : deployment.environment === 'eval' ? 'trial' : 'canary'
  if (!['frozen', 'retired', expectedStatus].includes(deployment.status)) fail('$.payload.deployment.status', 'does not match the non-Production environment')

  const suite = experiment.suite
  const records = experiment.runRecords
  const expectedCount = suite.candidates.length * suite.cases.length * suite.seeds.length
  if (!Number.isSafeInteger(expectedCount) || records.length !== expectedCount) {
    fail('$.payload.experiment.runRecords', `must contain exactly candidates x cases x seeds (${expectedCount}) records`)
  }
  const candidates = new Map(suite.candidates.map(candidate => [candidate.candidateId, candidate]))
  const cases = new Map(suite.cases.map(item => [item.caseId, item]))
  const seedIndexes = new Map(suite.seeds.map((seed, index) => [seed, index + 1]))
  const combinations = new Set<string>()
  for (const [index, record] of records.entries()) {
    const path = `$.payload.experiment.runRecords[${index}]`
    if (!verifyExperimentRunRecord(record)) fail(`${path}.recordDigest`, 'record digest verification failed')
    const candidate = candidates.get(record.candidateId)
    const item = cases.get(record.caseId)
    const repeatIndex = seedIndexes.get(record.seed)
    if (candidate === undefined) fail(`${path}.candidateId`, 'does not reference a suite candidate')
    if (item === undefined) fail(`${path}.caseId`, 'does not reference a suite case')
    if (repeatIndex === undefined) fail(`${path}.seed`, 'does not reference a suite seed')
    const combination = `${record.candidateId}\u0000${record.caseId}\u0000${record.seed}`
    if (combinations.has(combination)) fail(path, 'duplicates a candidate/case/seed combination')
    combinations.add(combination)
    if (record.runId !== expectedRunId(suite.suiteDigest, record.candidateId, record.caseId, record.seed)) fail(`${path}.runId`, 'is not derived from the suite combination')
    if (record.experimentId !== suite.experimentId || record.suiteDigest !== suite.suiteDigest) fail(path, 'does not reference the suite identity')
    if (record.variant !== candidate.variant || record.releaseId !== candidate.releaseId || record.releaseDigest !== candidate.releaseDigest ||
      record.deploymentId !== candidate.deploymentId || record.deploymentDigest !== candidate.deploymentDigest || record.deliveryEnvironment !== candidate.deliveryEnvironment) {
      fail(path, 'does not match its candidate identity')
    }
    if (candidate.releaseId !== release.releaseId || candidate.releaseDigest !== release.releaseDigest || candidate.deploymentId !== deployment.deploymentId ||
      candidate.deploymentDigest !== deployment.deploymentDigest || candidate.deliveryEnvironment !== deployment.environment) {
      fail(`$.payload.experiment.suite.candidates.${candidate.candidateId}`, 'does not reference the bundled Release/Deployment')
    }
    if (record.fixtureId !== item.fixtureId || record.fixtureDigest !== item.fixtureDigest || record.dataBoundary !== item.dataBoundary ||
      record.expectedOutputDigest !== item.expectedOutputDigests[record.candidateId]) {
      fail(path, 'does not match its case fixture contract')
    }
    if (record.repeatIndex !== repeatIndex) fail(`${path}.repeatIndex`, 'does not match the seed position')
    if (record.truth.basis !== record.dataBoundary || record.truth.simulated !== (record.dataBoundary === 'synthetic')) fail(`${path}.truth`, 'does not match dataBoundary')
    if (record.status === 'passed' && (!record.hardGatePassed || record.outputDigest !== record.expectedOutputDigest)) fail(`${path}.status`, 'passed record must satisfy its expected digest')
    if (record.status === 'failed' && record.hardGatePassed) fail(`${path}.hardGatePassed`, 'failed record cannot pass the hard gate')
    const lifecycle = record.lifecycle
    if (Date.parse(lifecycle.startedAt) < Date.parse(lifecycle.queuedAt) || Date.parse(lifecycle.finishedAt) < Date.parse(lifecycle.startedAt) ||
      lifecycle.occurredAt !== lifecycle.finishedAt || Date.parse(lifecycle.observedAt) < Date.parse(lifecycle.occurredAt) || Date.parse(lifecycle.observedAt) > Date.parse(bundle.observedAt)) {
      fail(`${path}.lifecycle`, 'timestamps are inconsistent')
    }
    if (record.timing.endToEndMs + 0.002 < record.timing.queueWaitMs + record.timing.executionMs) fail(`${path}.timing.endToEndMs`, 'is shorter than measured components')
  }
  if (combinations.size !== expectedCount) fail('$.payload.experiment.runRecords', 'does not close every suite combination')
  if (executor.health.completedRunCount !== records.filter(record => record.lifecycle.state === 'completed').length) {
    fail('$.payload.executor.health.completedRunCount', 'does not match completed RunRecords')
  }
  if (!executor.capabilities.modelInvocation) {
    const invocationDrift = records.some(record => record.modelInvocations.status !== 'available' || record.modelInvocations.value.count !== 0)
    if (invocationDrift) fail('$.payload.executor.capabilities.modelInvocation', 'is false but a RunRecord does not prove zero invocations')
  }

  let expectedScorecard: ExperimentScorecard
  try {
    expectedScorecard = createExperimentScorecard(suite, records, experiment.scorecard.createdAt)
  } catch (error: unknown) {
    fail('$.payload.experiment', error instanceof Error ? error.message : 'scorecard recomputation failed')
  }
  if (!canonicalEqual(experiment.scorecard, expectedScorecard)) fail('$.payload.experiment.scorecard', 'does not equal the recomputed scorecard')
  if (experiment.scorecard.experimentId !== suite.experimentId || experiment.scorecard.suiteDigest !== suite.suiteDigest || experiment.scorecard.runCount !== records.length) {
    fail('$.payload.experiment.scorecard', 'does not reference the complete suite')
  }
  const expectedBlockers = experiment.scorecard.gates
    .filter(gate => gate.status !== 'passed')
    .map(gate => ({ id: gate.id, status: gate.status as 'blocked' | 'deferred', reason: gate.reason }))
  if (!canonicalEqual(bundle.payload.blockers, expectedBlockers)) fail('$.payload.blockers', 'must equal every non-passed scorecard gate')
  if (!canonicalEqual(bundle.payload.usageCost, expectedUsageCost(records))) fail('$.payload.usageCost', 'does not equal RunRecord usage/cost aggregation')

  const evidence = bundle.payload.evidence
  if (!evidence.some(item => item.type === 'experiment-suite' && item.digest === suite.suiteDigest)) fail('$.payload.evidence', 'does not bind the suite digest')
  if (!evidence.some(item => item.type === 'scorecard' && item.digest === experiment.scorecard.scorecardDigest)) fail('$.payload.evidence', 'does not bind the scorecard digest')
  for (const candidate of suite.candidates) {
    if (!evidence.some(item => item.type === 'implementation' && item.digest === candidate.implementationDigest)) {
      fail('$.payload.evidence', `does not bind implementation ${candidate.candidateId}`)
    }
  }
}

export function verifyNativeExperimentBundle(value: unknown): value is NativeExperimentBundle {
  try {
    assertNativeExperimentBundle(value)
    return true
  } catch {
    return false
  }
}

export function sealNativeTransferManifest(input: Omit<NativeTransferManifest, 'manifestDigest'> | NativeTransferManifest): NativeTransferManifest {
  const { manifestDigest: _ignored, ...body } = input as NativeTransferManifest
  const cloned = JSON.parse(JSON.stringify(body)) as Omit<NativeTransferManifest, 'manifestDigest'>
  return { ...cloned, manifestDigest: canonicalSha256(cloned) }
}

function assertManifestShape(value: unknown): NativeTransferManifest {
  const manifest = objectAt(value, '$', ['schemaVersion', 'createdAt', 'producer', 'sourceIdentity', 'artifacts', 'exclusions', 'manifestDigest'])
  literalAt(manifest.schemaVersion, '$.schemaVersion', NATIVE_TRANSFER_MANIFEST_SCHEMA_VERSION)
  isoAt(manifest.createdAt, '$.createdAt')
  const producer = objectAt(manifest.producer, '$.producer', ['project', 'branch', 'bundleSourceCommit', 'contractImplementation'])
  stringAt(producer.project, '$.producer.project')
  stringAt(producer.branch, '$.producer.branch')
  if (!/^[a-f0-9]{40,64}$/.test(stringAt(producer.bundleSourceCommit, '$.producer.bundleSourceCommit'))) fail('$.producer.bundleSourceCommit', 'must be a Git revision')
  const implementation = objectAt(producer.contractImplementation, '$.producer.contractImplementation', ['path', 'fileSha256'])
  relativePathAt(implementation.path, '$.producer.contractImplementation.path')
  digestAt(implementation.fileSha256, '$.producer.contractImplementation.fileSha256')
  const identity = objectAt(manifest.sourceIdentity, '$.sourceIdentity', ['releaseId', 'releaseDigest', 'sourceSha256', 'deploymentId', 'deploymentDigest', 'experimentId', 'suiteDigest'])
  idAt(identity.releaseId, '$.sourceIdentity.releaseId')
  digestAt(identity.releaseDigest, '$.sourceIdentity.releaseDigest')
  digestAt(identity.sourceSha256, '$.sourceIdentity.sourceSha256')
  idAt(identity.deploymentId, '$.sourceIdentity.deploymentId')
  digestAt(identity.deploymentDigest, '$.sourceIdentity.deploymentDigest')
  idAt(identity.experimentId, '$.sourceIdentity.experimentId')
  digestAt(identity.suiteDigest, '$.sourceIdentity.suiteDigest')
  const artifacts = objectAt(manifest.artifacts, '$.artifacts', ['nativeBundle', 'schema', 'legacyCompatibility'])
  const native = objectAt(artifacts.nativeBundle, '$.artifacts.nativeBundle', [
    'path', 'fileSha256', 'payloadDigest', 'envelopeSchemaVersion', 'bundleSchemaVersion', 'kind', 'runCount',
  ])
  relativePathAt(native.path, '$.artifacts.nativeBundle.path')
  digestAt(native.fileSha256, '$.artifacts.nativeBundle.fileSha256')
  digestAt(native.payloadDigest, '$.artifacts.nativeBundle.payloadDigest')
  literalAt(native.envelopeSchemaVersion, '$.artifacts.nativeBundle.envelopeSchemaVersion', 'sanitized-envelope/v1')
  literalAt(native.bundleSchemaVersion, '$.artifacts.nativeBundle.bundleSchemaVersion', NATIVE_BUNDLE_SCHEMA_VERSION)
  literalAt(native.kind, '$.artifacts.nativeBundle.kind', NATIVE_BUNDLE_KIND)
  numberAt(native.runCount, '$.artifacts.nativeBundle.runCount', true)
  const schema = objectAt(artifacts.schema, '$.artifacts.schema', ['path', 'fileSha256', 'schemaId'])
  relativePathAt(schema.path, '$.artifacts.schema.path')
  digestAt(schema.fileSha256, '$.artifacts.schema.fileSha256')
  literalAt(schema.schemaId, '$.artifacts.schema.schemaId', NATIVE_BUNDLE_SCHEMA_ID)
  const legacy = objectAt(artifacts.legacyCompatibility, '$.artifacts.legacyCompatibility', ['path', 'fileSha256', 'status', 'importable'])
  relativePathAt(legacy.path, '$.artifacts.legacyCompatibility.path')
  digestAt(legacy.fileSha256, '$.artifacts.legacyCompatibility.fileSha256')
  literalAt(legacy.status, '$.artifacts.legacyCompatibility.status', 'incompatible')
  literalAt(legacy.importable, '$.artifacts.legacyCompatibility.importable', false)
  const exclusions = arrayAt(manifest.exclusions, '$.exclusions', REQUIRED_NATIVE_TRANSFER_EXCLUSIONS.length).map((item, index) => stringAt(item, `$.exclusions[${index}]`))
  if (new Set(exclusions).size !== exclusions.length || !canonicalEqual([...exclusions].sort(), [...REQUIRED_NATIVE_TRANSFER_EXCLUSIONS])) {
    fail('$.exclusions', 'must contain the complete unique redaction boundary')
  }
  digestAt(manifest.manifestDigest, '$.manifestDigest')
  return value as NativeTransferManifest
}

export function assertNativeTransferManifest(value: unknown, files: NativeTransferFiles): asserts value is NativeTransferManifest {
  const manifest = assertManifestShape(value)
  const { manifestDigest, ...body } = manifest
  if (canonicalSha256(body) !== manifestDigest) fail('$.manifestDigest', 'does not match the canonical manifest body')
  const redactionFindings = scanSanitizedPayload(manifest)
  if (redactionFindings.length > 0) fail(redactionFindings[0]?.path ?? '$', redactionFindings[0]?.reason ?? 'redaction scan failed')
  if (hashBytes(files.nativeBundle) !== manifest.artifacts.nativeBundle.fileSha256) fail('$.artifacts.nativeBundle.fileSha256', 'does not match the transfer file')
  if (hashBytes(files.schema) !== manifest.artifacts.schema.fileSha256) fail('$.artifacts.schema.fileSha256', 'does not match the schema file')
  if (hashBytes(files.validatorImplementation) !== manifest.producer.contractImplementation.fileSha256) fail('$.producer.contractImplementation.fileSha256', 'does not match the validator implementation')
  if (hashBytes(files.legacyCompatibility) !== manifest.artifacts.legacyCompatibility.fileSha256) fail('$.artifacts.legacyCompatibility.fileSha256', 'does not match the legacy report')
  let bundleValue: unknown
  let schemaValue: unknown
  let legacyValue: unknown
  try { bundleValue = JSON.parse(files.nativeBundle.toString()) } catch { fail('$.artifacts.nativeBundle', 'is not valid JSON') }
  try { schemaValue = JSON.parse(files.schema.toString()) } catch { fail('$.artifacts.schema', 'is not valid JSON') }
  try { legacyValue = JSON.parse(files.legacyCompatibility.toString()) } catch { fail('$.artifacts.legacyCompatibility', 'is not valid JSON') }
  assertNativeExperimentBundle(bundleValue)
  const bundle = bundleValue as NativeExperimentBundle
  const schema = objectAt(schemaValue, '$schema', ['$schema', '$id', 'title', 'type', 'additionalProperties', 'required', 'properties', '$defs'])
  literalAt(schema.$id, '$schema.$id', NATIVE_BUNDLE_SCHEMA_ID)
  const legacy = dynamicObjectAt(legacyValue, '$legacy')
  literalAt(legacy.status, '$legacy.status', 'incompatible')
  literalAt(legacy.importable, '$legacy.importable', false)
  if (manifest.artifacts.nativeBundle.payloadDigest !== bundle.payloadDigest || manifest.artifacts.nativeBundle.runCount !== bundle.payload.experiment.runRecords.length) {
    fail('$.artifacts.nativeBundle', 'does not bind the bundle payload identity and dynamic run count')
  }
  if (manifest.sourceIdentity.releaseId !== bundle.payload.release.releaseId || manifest.sourceIdentity.releaseDigest !== bundle.payload.release.releaseDigest ||
    manifest.sourceIdentity.sourceSha256 !== bundle.payload.release.identity.sourceSha256 ||
    manifest.sourceIdentity.deploymentId !== bundle.payload.deployment.deploymentId || manifest.sourceIdentity.deploymentDigest !== bundle.payload.deployment.deploymentDigest ||
    manifest.sourceIdentity.experimentId !== bundle.payload.experiment.suite.experimentId || manifest.sourceIdentity.suiteDigest !== bundle.payload.experiment.suite.suiteDigest) {
    fail('$.sourceIdentity', 'does not match the native bundle')
  }
}

export function verifyNativeTransferManifest(value: unknown, files: NativeTransferFiles): value is NativeTransferManifest {
  try {
    assertNativeTransferManifest(value, files)
    return true
  } catch {
    return false
  }
}
