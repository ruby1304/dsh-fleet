import { createHash } from 'node:crypto'
import {
  canonicalSha256,
  sealReleaseManifest,
  verifyReleaseManifest,
} from './delivery.ts'
import type {
  AgentReleaseManifest,
  AgentReleaseStatus,
  DeliveryEnvironment,
  ReleaseArtifact,
  ReleaseGateResult,
  ReleaseTransition,
  ReleaseVerification,
} from './types.ts'

export const AGENT_RELEASE_SCHEMA_VERSION = 'agent-release/v1' as const
export const AGENT_DEPLOYMENT_SCHEMA_VERSION = 'agent-deployment/v1' as const

export interface ImmutableAgentRelease {
  schemaVersion: typeof AGENT_RELEASE_SCHEMA_VERSION
  releaseId: string
  agentId: string
  version: string
  policyVersion: AgentReleaseManifest['policyVersion']
  createdAt: string
  sourceRevision: string
  identity: AgentReleaseManifest['identity']
  artifacts: ReleaseArtifact[]
  releaseDigest: string
}

export interface AgentDeployment {
  schemaVersion: typeof AGENT_DEPLOYMENT_SCHEMA_VERSION
  deploymentId: string
  releaseId: string
  releaseDigest: string
  agentId: string
  policyVersion: AgentReleaseManifest['policyVersion']
  environment: DeliveryEnvironment
  status: AgentReleaseStatus
  active: boolean
  revision: number
  createdAt: string
  updatedAt: string
  verifications: ReleaseVerification[]
  benchmarkRunId?: string
  probeTaskId?: string
  gates: ReleaseGateResult[]
  transitions: ReleaseTransition[]
  frozenReason?: string
  legacySourceManifestSha256?: string
  deploymentDigest: string
}

export interface SplitReleaseDeployment {
  release: Readonly<ImmutableAgentRelease>
  deployment: Readonly<AgentDeployment>
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item)
  return value
}

function sealRelease(body: Omit<ImmutableAgentRelease, 'releaseDigest'>): Readonly<ImmutableAgentRelease> {
  return deepFreeze({ ...clone(body), releaseDigest: canonicalSha256(body) })
}

function sealDeployment(body: Omit<AgentDeployment, 'deploymentDigest'>): Readonly<AgentDeployment> {
  return deepFreeze({ ...clone(body), deploymentDigest: canonicalSha256(body) })
}

export function verifyImmutableAgentRelease(release: ImmutableAgentRelease): boolean {
  const { releaseDigest, ...body } = release
  return /^[a-f0-9]{64}$/.test(releaseDigest) && canonicalSha256(body) === releaseDigest
}

export function verifyAgentDeployment(deployment: AgentDeployment): boolean {
  const { deploymentDigest, ...body } = deployment
  return /^[a-f0-9]{64}$/.test(deploymentDigest) &&
    /^[a-f0-9]{64}$/.test(deployment.releaseDigest) &&
    Number.isInteger(deployment.revision) && deployment.revision >= 1 &&
    canonicalSha256(body) === deploymentDigest
}

function legacyDeploymentId(releaseId: string): string {
  return `legacy-${sha256(`agent-deployment:${releaseId}`).slice(0, 24)}`
}

/**
 * Splits the mutable V1 manifest without changing or rewriting it. The release
 * digest excludes every environment-dependent field, so deployment revisions
 * cannot change the immutable release identity.
 */
export function splitLegacyReleaseManifest(manifest: AgentReleaseManifest): SplitReleaseDeployment {
  if (!verifyReleaseManifest(manifest)) throw new TypeError('legacy release manifest verification failed')
  const release = sealRelease({
    schemaVersion: AGENT_RELEASE_SCHEMA_VERSION,
    releaseId: manifest.id,
    agentId: manifest.agentId,
    version: manifest.version,
    policyVersion: manifest.policyVersion,
    createdAt: manifest.createdAt,
    sourceRevision: manifest.sourceRevision,
    identity: clone(manifest.identity),
    artifacts: clone(manifest.artifacts),
  })
  const deployment = sealDeployment({
    schemaVersion: AGENT_DEPLOYMENT_SCHEMA_VERSION,
    deploymentId: legacyDeploymentId(manifest.id),
    releaseId: release.releaseId,
    releaseDigest: release.releaseDigest,
    agentId: release.agentId,
    policyVersion: manifest.policyVersion,
    environment: manifest.environment,
    status: manifest.status,
    active: manifest.active,
    revision: Math.max(1, manifest.transitions.length),
    createdAt: manifest.createdAt,
    updatedAt: manifest.updatedAt,
    verifications: clone(manifest.verifications),
    ...(manifest.benchmarkRunId === undefined ? {} : { benchmarkRunId: manifest.benchmarkRunId }),
    ...(manifest.probeTaskId === undefined ? {} : { probeTaskId: manifest.probeTaskId }),
    gates: clone(manifest.gates),
    transitions: clone(manifest.transitions),
    ...(manifest.frozenReason === undefined ? {} : { frozenReason: manifest.frozenReason }),
    legacySourceManifestSha256: manifest.manifestSha256,
  })
  return { release, deployment }
}

/** Reconstructs the existing V1 object for current Controller/API consumers. */
export function projectLegacyReleaseManifest(release: ImmutableAgentRelease, deployment: AgentDeployment): AgentReleaseManifest {
  if (!verifyImmutableAgentRelease(release)) throw new TypeError('immutable release verification failed')
  if (!verifyAgentDeployment(deployment)) throw new TypeError('deployment verification failed')
  if (deployment.releaseId !== release.releaseId || deployment.releaseDigest !== release.releaseDigest || deployment.agentId !== release.agentId) {
    throw new TypeError('deployment does not reference this immutable release')
  }
  return sealReleaseManifest({
    schemaVersion: 1,
    id: release.releaseId,
    agentId: release.agentId,
    version: release.version,
    policyVersion: release.policyVersion,
    status: deployment.status,
    environment: deployment.environment,
    active: deployment.active,
    createdAt: release.createdAt,
    updatedAt: deployment.updatedAt,
    sourceRevision: release.sourceRevision,
    identity: clone(release.identity),
    artifacts: clone(release.artifacts),
    verifications: clone(deployment.verifications),
    ...(deployment.benchmarkRunId === undefined ? {} : { benchmarkRunId: deployment.benchmarkRunId }),
    ...(deployment.probeTaskId === undefined ? {} : { probeTaskId: deployment.probeTaskId }),
    gates: clone(deployment.gates),
    transitions: clone(deployment.transitions),
    ...(deployment.frozenReason === undefined ? {} : { frozenReason: deployment.frozenReason }),
  })
}

function statusFor(environment: DeliveryEnvironment): AgentReleaseStatus {
  if (environment === 'dev') return 'draft'
  if (environment === 'eval') return 'trial'
  if (environment === 'shadow') return 'canary'
  return 'production'
}

const ENVIRONMENTS: DeliveryEnvironment[] = ['dev', 'eval', 'shadow', 'production']

function requiredGateFailures(deployment: AgentDeployment, target: DeliveryEnvironment): ReleaseGateResult[] {
  const targetIndex = ENVIRONMENTS.indexOf(target)
  return deployment.gates.filter(item => ENVIRONMENTS.indexOf(item.requiredFrom) <= targetIndex && item.status !== 'passed')
}

/**
 * Advances only Deployment state. Production stays fail-closed behind the same
 * probe, independent human review, and longitudinal scorecard gate identifiers.
 */
export function promoteAgentDeployment(deployment: AgentDeployment, target: DeliveryEnvironment, actor: string, at = new Date().toISOString()): Readonly<AgentDeployment> {
  if (!verifyAgentDeployment(deployment)) throw new TypeError('deployment verification failed')
  const currentIndex = ENVIRONMENTS.indexOf(deployment.environment)
  if (ENVIRONMENTS[currentIndex + 1] !== target) throw new TypeError(`deployment may only promote from ${deployment.environment} to ${ENVIRONMENTS[currentIndex + 1] ?? 'no further environment'}`)
  const failures = requiredGateFailures(deployment, target)
  if (failures.length > 0) throw new TypeError(`deployment promotion blocked by gates: ${failures.map(item => item.id).join(', ')}`)
  const transition: ReleaseTransition = {
    at,
    actor,
    action: 'promoted',
    fromEnvironment: deployment.environment,
    toEnvironment: target,
    gateSnapshotSha256: canonicalSha256(deployment.gates),
  }
  const { deploymentDigest: _digest, legacySourceManifestSha256: _legacy, ...body } = deployment
  return sealDeployment({
    ...clone(body),
    environment: target,
    status: statusFor(target),
    revision: deployment.revision + 1,
    updatedAt: at,
    transitions: [...clone(deployment.transitions), transition],
  })
}
