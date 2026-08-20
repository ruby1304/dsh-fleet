import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type {
  AgentReleaseManifest,
  BenchmarkRun,
  BusinessAgentConfig,
  DeliveryEnvironment,
  DeliveryEnvironmentPolicy,
  PlatformTask,
  ReleaseArtifact,
  ReleaseGateResult,
  ReleaseVerification,
  ReleaseVerificationKind,
} from './types.ts'
import { agentConfigHash } from './config.ts'

export const DELIVERY_POLICY_VERSION = 'agent-delivery/v1' as const

export const DELIVERY_ENVIRONMENTS: DeliveryEnvironmentPolicy[] = [
  { environment: 'dev', dataBoundary: 'synthetic-or-redacted', productionData: false, writes: false, externalNetwork: false, requiresHumanApproval: false },
  { environment: 'eval', dataBoundary: 'test-or-frozen-fixtures', productionData: false, writes: false, externalNetwork: false, requiresHumanApproval: false },
  { environment: 'shadow', dataBoundary: 'production-read-only', productionData: true, writes: false, externalNetwork: false, requiresHumanApproval: false },
  { environment: 'production', dataBoundary: 'production-read-only', productionData: true, writes: false, externalNetwork: false, requiresHumanApproval: true },
]

const environments: DeliveryEnvironment[] = ['dev', 'eval', 'shadow', 'production']
const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonical(item)]))
}

export function canonicalSha256(value: unknown): string {
  return sha256(JSON.stringify(canonical(value)))
}

export function sealReleaseManifest(release: Omit<AgentReleaseManifest, 'manifestSha256'> | AgentReleaseManifest): AgentReleaseManifest {
  const { manifestSha256: _ignored, ...body } = release as AgentReleaseManifest
  return { ...body, manifestSha256: canonicalSha256(body) }
}

export function verifyReleaseManifest(release: AgentReleaseManifest): boolean {
  const { manifestSha256, ...body } = release
  return /^[a-f0-9]{64}$/.test(manifestSha256) && canonicalSha256(body) === manifestSha256
}

async function fileSha256(path: string): Promise<string> {
  return sha256(await readFile(path))
}

async function artifact(kind: ReleaseArtifact['kind'], config: { version: string; path: string }): Promise<ReleaseArtifact> {
  return { kind, version: config.version, path: config.path, sha256: await fileSha256(config.path) }
}

function provider(agent: BusinessAgentConfig): string {
  return agent.runner.kind === 'kimi-code' ? 'managed:kimi-code' : agent.runner.provider
}

function toolContract(agent: BusinessAgentConfig, implementations: Array<{ name: string; path: string; sha256: string }>): unknown {
  if (agent.runner.kind === 'kimi-code') {
    return {
      allowedTools: [...agent.runner.allowedTools].sort(),
      mcpServers: agent.runner.mcpServers.map(server => ({ name: server.name, command: server.command, args: server.args, enabledTools: [...server.enabledTools].sort() })).sort((left, right) => left.name.localeCompare(right.name)),
      implementations,
    }
  }
  return { cordisPath: agent.runner.cordisPath, mode: agent.permissions.mode, externalNetwork: agent.permissions.externalNetwork, implementations }
}

export interface CreateReleaseInput {
  version: string
  sourceRevision: string
  actor?: string
  at?: string
}

export async function createReleaseManifest(agent: BusinessAgentConfig, input: CreateReleaseInput): Promise<AgentReleaseManifest> {
  if (agent.delivery === undefined) throw new TypeError(`agent ${agent.id} has no delivery artifacts configured`)
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.-]+)?$/.test(input.version)) throw new TypeError('release version must be semantic version text')
  if (!/^[A-Za-z0-9][A-Za-z0-9._+/-]{0,127}$/.test(input.sourceRevision)) throw new TypeError('sourceRevision is invalid')
  const at = input.at ?? new Date().toISOString()
  const harnessPath = agent.runner.kind === 'kimi-code' ? agent.runner.agentFile : agent.runner.cordisPath
  const toolImplementations = await Promise.all(agent.delivery.toolImplementations.map(async item => ({ ...item, sha256: await fileSha256(item.path) })))
  const release = {
    schemaVersion: 1 as const,
    id: randomUUID(),
    agentId: agent.id,
    version: input.version,
    policyVersion: DELIVERY_POLICY_VERSION,
    status: 'draft' as const,
    environment: 'dev' as const,
    active: true,
    createdAt: at,
    updatedAt: at,
    sourceRevision: input.sourceRevision,
    identity: {
      sourceSha256: await fileSha256(agent.delivery.sourcePath),
      configSha256: agentConfigHash(agent),
      harnessSha256: await fileSha256(harnessPath),
      toolContractSha256: canonicalSha256(toolContract(agent, toolImplementations)),
      toolImplementations,
      runnerKind: agent.runner.kind,
      provider: provider(agent),
      model: agent.runner.model,
      permissionMode: agent.permissions.mode,
      externalNetwork: agent.permissions.externalNetwork,
    },
    artifacts: await Promise.all([
      artifact('requirements', agent.delivery.requirements),
      artifact('design', agent.delivery.design),
      artifact('evaluation', agent.delivery.evaluation),
    ]),
    verifications: [],
    gates: [] as ReleaseGateResult[],
    transitions: [{ at, actor: input.actor ?? 'console', action: 'created' as const, toEnvironment: 'dev' as const }],
  }
  return sealReleaseManifest(release)
}

export interface GateContext {
  benchmark?: BenchmarkRun
  probe?: PlatformTask
  auditValid: boolean
}

const verification = (release: AgentReleaseManifest, kind: ReleaseVerificationKind): ReleaseVerification | undefined =>
  [...release.verifications].reverse().find(item => item.kind === kind)

function gate(id: string, requiredFrom: ReleaseGateResult['requiredFrom'], passed: boolean | undefined, reason: string, evidenceRef?: string): ReleaseGateResult {
  return { id, requiredFrom, status: passed === undefined ? 'pending' : passed ? 'passed' : 'failed', reason, ...(evidenceRef === undefined ? {} : { evidenceRef }) }
}

export function evaluateReleaseGates(release: AgentReleaseManifest, context: GateContext): ReleaseGateResult[] {
  const tests = verification(release, 'tests')
  const build = verification(release, 'build')
  const scorecard = verification(release, 'shadow-scorecard')
  const benchmark = context.benchmark
  const benchmarkIdentity = benchmark !== undefined &&
    benchmark.agentId === release.agentId &&
    benchmark.releaseId === release.id &&
    benchmark.configHash === release.identity.configSha256 &&
    benchmark.runnerKind === release.identity.runnerKind &&
    benchmark.provider === release.identity.provider &&
    benchmark.model === release.identity.model &&
    benchmark.harnessSha256 === release.identity.harnessSha256
  const benchmarkPassed = benchmarkIdentity && benchmark?.status === 'completed' && benchmark.summary.total > 0 && benchmark.summary.passed === benchmark.summary.total && benchmark.summary.failed === 0 && benchmark.summary.errors === 0
  const probe = context.probe
  const probePassed = probe !== undefined && probe.agentId === release.agentId && probe.releaseId === release.id && probe.deliveryEnvironment === 'shadow' && probe.status === 'succeeded' && probe.input?.environment === 'production' && probe.evidence?.deliveryEnvironment === 'shadow' && probe.evidence.executionMode === 'deterministic' && probe.evidence.modelInvoked === false && probe.evidence.bundleSha256 !== undefined
  return [
    gate('artifacts.versioned', 'eval', release.artifacts.length === 3 && release.artifacts.every(item => item.version.length > 0 && /^[a-f0-9]{64}$/.test(item.sha256)), 'requirements, design, and evaluation artifacts are versioned and hashed'),
    gate('source.frozen', 'eval', release.sourceRevision.length > 0 && /^[a-f0-9]{64}$/.test(release.identity.sourceSha256), 'source revision and built runtime hash are frozen'),
    gate('tools.implementation-frozen', 'eval', release.identity.toolImplementations !== undefined && release.identity.toolImplementations.length > 0 && release.identity.toolImplementations.every(item => item.name.length > 0 && item.path.length > 0 && /^[a-f0-9]{64}$/.test(item.sha256)), 'tool implementation files are explicitly named and content-addressed'),
    gate('permissions.read-only', 'eval', release.identity.permissionMode === 'read-only', 'release has no write authority'),
    gate('network.external-disabled', 'eval', release.identity.externalNetwork === false, 'external network tools are disabled'),
    gate('verification.tests', 'eval', tests?.status === 'passed', tests === undefined ? 'test evidence is missing' : `latest test evidence is ${tests.status}`, tests?.id),
    gate('verification.build', 'eval', build?.status === 'passed', build === undefined ? 'build evidence is missing' : `latest build evidence is ${build.status}`, build?.id),
    gate('audit.valid', 'eval', context.auditValid, 'tamper-evident audit chain is valid'),
    gate('benchmark.automatic', 'shadow', benchmark === undefined ? undefined : benchmarkPassed, benchmark === undefined ? 'benchmark evidence is missing' : benchmarkPassed ? 'benchmark identity matches and every automatic case passed' : 'benchmark is incomplete, failed, or does not match this manifest', benchmark?.id),
    gate('probe.production-read-only', 'production', probe === undefined ? undefined : probePassed, probe === undefined ? 'shadow production-read-only probe is missing' : probePassed ? 'probe ran in shadow with deterministic execution and no model call' : 'probe is not a matching deterministic production read-only task from shadow', probe?.id),
    gate('benchmark.human-review', 'production', benchmark === undefined ? undefined : benchmark.review.status === 'accepted', benchmark === undefined ? 'human review evidence is missing' : `benchmark human review is ${benchmark.review.status}`, benchmark?.id),
    gate('shadow.scorecard', 'production', scorecard?.status === 'passed', scorecard === undefined ? 'shadow scorecard is missing' : `latest shadow scorecard is ${scorecard.status}`, scorecard?.id),
  ]
}

function statusFor(environment: DeliveryEnvironment): AgentReleaseManifest['status'] {
  if (environment === 'dev') return 'draft'
  if (environment === 'eval') return 'trial'
  if (environment === 'shadow') return 'canary'
  return 'production'
}

function noteHash(note: string | undefined): string | undefined {
  return note === undefined || note.length === 0 ? undefined : sha256(note)
}

export function requiredGates(gates: ReleaseGateResult[], target: DeliveryEnvironment): ReleaseGateResult[] {
  const targetIndex = environments.indexOf(target)
  return gates.filter(item => environments.indexOf(item.requiredFrom) <= targetIndex)
}

export function recordReleaseVerification(release: AgentReleaseManifest, item: Omit<ReleaseVerification, 'id' | 'recordedAt'> & { recordedAt?: string }): AgentReleaseManifest {
  if (release.status === 'retired') throw new TypeError('retired releases cannot accept verification')
  if (!/^[a-f0-9]{64}$/.test(item.evidenceSha256)) throw new TypeError('verification evidenceSha256 must contain 64 lowercase hex characters')
  if (item.command !== undefined && (item.command.length === 0 || item.command.length > 500)) throw new TypeError('verification command must contain 1 to 500 characters')
  if (item.note !== undefined && item.note.length > 2000) throw new TypeError('verification note must contain at most 2000 characters')
  const at = item.recordedAt ?? new Date().toISOString()
  const value: ReleaseVerification = { ...item, id: randomUUID(), recordedAt: at }
  return sealReleaseManifest({
    ...release,
    updatedAt: at,
    verifications: [...release.verifications, value],
    transitions: [...release.transitions, { at, actor: item.recordedBy, action: 'verification-recorded', ...(noteHash(item.note) === undefined ? {} : { noteHash: noteHash(item.note) as string }) }],
  })
}

export function promoteReleaseManifest(release: AgentReleaseManifest, target: DeliveryEnvironment, actor: string, context: GateContext, note?: string): { release: AgentReleaseManifest; missing: ReleaseGateResult[] } {
  if (release.status === 'frozen' || release.status === 'retired') throw new TypeError(`${release.status} release cannot be promoted`)
  const currentIndex = environments.indexOf(release.environment)
  if (environments[currentIndex + 1] !== target) throw new TypeError(`release may only promote from ${release.environment} to ${environments[currentIndex + 1] ?? 'no further environment'}`)
  const at = new Date().toISOString()
  const gates = evaluateReleaseGates(release, context)
  const missing = requiredGates(gates, target).filter(item => item.status !== 'passed')
  const transition = {
    at,
    actor,
    action: missing.length === 0 ? 'promoted' as const : 'promotion-rejected' as const,
    fromEnvironment: release.environment,
    toEnvironment: target,
    ...(noteHash(note) === undefined ? {} : { noteHash: noteHash(note) as string }),
    gateSnapshotSha256: canonicalSha256(gates),
  }
  const next = sealReleaseManifest({
    ...release,
    updatedAt: at,
    ...(missing.length === 0 ? { environment: target, status: statusFor(target) } : {}),
    gates,
    transitions: [...release.transitions, transition],
  })
  return { release: next, missing }
}

export function freezeReleaseManifest(release: AgentReleaseManifest, actor: string, reason: string): AgentReleaseManifest {
  if (release.status === 'retired') throw new TypeError('retired release cannot be frozen')
  if (reason.trim().length === 0 || reason.length > 2000) throw new TypeError('freeze reason must contain 1 to 2000 characters')
  const at = new Date().toISOString()
  return sealReleaseManifest({
    ...release,
    status: 'frozen',
    updatedAt: at,
    frozenReason: reason,
    transitions: [...release.transitions, { at, actor, action: 'frozen', fromEnvironment: release.environment, toEnvironment: release.environment, noteHash: sha256(reason) }],
  })
}

export function rollbackReleaseManifest(release: AgentReleaseManifest, actor: string, reason: string): AgentReleaseManifest {
  if (release.status === 'retired') throw new TypeError('retired release cannot be rolled back')
  if (reason.trim().length === 0 || reason.length > 2000) throw new TypeError('rollback reason must contain 1 to 2000 characters')
  const currentIndex = environments.indexOf(release.environment)
  const target = environments[currentIndex - 1]
  if (target === undefined) throw new TypeError('dev release has no earlier environment')
  const at = new Date().toISOString()
  const { frozenReason: _ignored, ...body } = release
  return sealReleaseManifest({
    ...body,
    environment: target,
    status: statusFor(target),
    updatedAt: at,
    transitions: [...release.transitions, { at, actor, action: 'rollback', fromEnvironment: release.environment, toEnvironment: target, noteHash: sha256(reason) }],
  })
}
