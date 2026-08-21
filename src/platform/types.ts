export type PlatformTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'canceled' | 'rejected'
export type BusinessTaskKind = 'log-query' | 'incident-triage' | 'cost-audit' | 'quality-review'
export type DeliveryEnvironment = 'dev' | 'eval' | 'shadow' | 'production'
export type AgentReleaseStatus = 'draft' | 'trial' | 'canary' | 'production' | 'frozen' | 'retired'
export type ReleaseVerificationKind = 'tests' | 'build' | 'shadow-scorecard'

export interface DshAgentRunnerConfig {
  kind: 'dsh-sdk'
  command: string
  args: string[]
  cordisPath: string
  cwd: string
  sessionRoot: string
  provider: string
  model: string
  maxTokens: number
  requestTimeoutMs: number
  envAllowlist: string[]
  autostart: boolean
}

export interface KimiMcpServerConfig {
  name: string
  command: string
  args: string[]
  env: Record<string, string>
  enabledTools: string[]
  startupTimeoutMs: number
  toolTimeoutMs: number
}

export interface KimiCodeRunnerConfig {
  kind: 'kimi-code'
  command: string
  args: string[]
  cwd: string
  kimiHome: string
  agentFile: string
  model: string
  requestTimeoutMs: number
  envAllowlist: string[]
  allowedTools: string[]
  mcpServers: KimiMcpServerConfig[]
  autostart: boolean
}

export type AgentRunnerConfig = DshAgentRunnerConfig | KimiCodeRunnerConfig

export interface DeliveryArtifactConfig {
  version: string
  path: string
}

export interface AgentDeliveryConfig {
  sourcePath: string
  toolImplementations: Array<{ name: string; path: string }>
  requirements: DeliveryArtifactConfig
  design: DeliveryArtifactConfig
  evaluation: DeliveryArtifactConfig
}

export interface BusinessAgentConfig {
  id: string
  name: string
  description?: string
  enabled: boolean
  taskKind: BusinessTaskKind
  skills: string[]
  inputModes: Array<'application/json' | 'text/plain'>
  outputModes: Array<'application/json' | 'text/plain'>
  runner: AgentRunnerConfig
  permissions: { mode: 'read-only'; externalNetwork: false }
  benchmarkPath: string
  executionMode: 'agent' | 'hybrid' | 'deterministic'
  delivery?: AgentDeliveryConfig
}

export interface AgentPlatformConfig {
  schemaVersion: 1
  stateDir: string
  agents: BusinessAgentConfig[]
}

export type RuntimeMeasurement<T> =
  | { status: 'available'; value: T; sourceRef: string }
  | { status: 'unavailable'; reasonCode: string }
  | { status: 'not-applicable'; reasonCode: string }

export interface RuntimeMeasurements {
  modelInvocations: RuntimeMeasurement<{ count: number }>
  toolCalls: RuntimeMeasurement<{ count: number; names: string[] }>
  usage: RuntimeMeasurement<{ inputTokens: number; cachedInputTokens: number; outputTokens: number }>
  cost: RuntimeMeasurement<{ amountMinor: string; currency: string }>
  runnerRetries: RuntimeMeasurement<{ count: number }>
}

export interface TaskEvidence {
  sha256: string
  eventCount: number
  notificationCount: number
  executionMode?: 'agent' | 'deterministic'
  modelInvoked?: boolean
  toolCallCount?: number
  bundleId?: string
  bundleSha256?: string
  measurements?: RuntimeMeasurements
  releaseId?: string
  releaseManifestSha256?: string
  deliveryEnvironment?: DeliveryEnvironment
}

export interface PlatformTask {
  id: string
  agentId: string
  source: 'console' | 'a2a' | 'benchmark'
  requestId?: string
  principalId?: string
  requestFingerprint?: string
  taskKind: BusinessTaskKind
  input?: Record<string, unknown>
  a2aContextId?: string
  a2aMessage?: unknown
  query?: LogQuery
  prompt: string
  status: PlatformTaskStatus
  statusHistory?: Array<{ status: PlatformTaskStatus; at: string }>
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  durationMs?: number
  sessionId?: string
  finalResponse?: string
  error?: string
  cancelRequestedAt?: string
  benchmarkRunId?: string
  benchmarkCaseId?: string
  evidence?: TaskEvidence
  releaseId?: string
  releaseManifestSha256?: string
  deliveryEnvironment?: DeliveryEnvironment
}

export type BenchmarkAssertion =
  | { type: 'contains'; value: string }
  | { type: 'not-contains'; value: string }
  | { type: 'regex'; value: string }
  | { type: 'min-length'; value: number }
  | { type: 'max-duration-ms'; value: number }

export interface BenchmarkCase {
  id: string
  name: string
  prompt: string
  input?: Record<string, unknown>
  assertions: BenchmarkAssertion[]
}

export interface BenchmarkSuite {
  schemaVersion: 1
  agentId: string
  name: string
  cases: BenchmarkCase[]
  sourceSha256?: string
}

export interface AssertionResult {
  assertion: BenchmarkAssertion
  passed: boolean
  detail: string
}

export interface BenchmarkCaseResult {
  caseId: string
  name: string
  taskId?: string
  status: 'pending' | 'passed' | 'failed' | 'error'
  assertions: AssertionResult[]
  error?: string
}

export interface BenchmarkReview {
  status: 'pending' | 'accepted' | 'rejected'
  reviewedAt?: string
  note?: string
}

export interface BenchmarkRun {
  id: string
  agentId: string
  suiteName: string
  suiteSha256?: string
  configHash?: string
  runnerKind?: AgentRunnerConfig['kind']
  provider?: string
  model?: string
  harnessSha256?: string
  releaseId?: string
  releaseManifestSha256?: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'interrupted'
  createdAt: string
  updatedAt: string
  finishedAt?: string
  cases: BenchmarkCaseResult[]
  summary: { total: number; passed: number; failed: number; errors: number }
  review: BenchmarkReview
  error?: string
}

export interface AuditEvent {
  sequence: number
  at: string
  type: string
  actor: string
  subject: string
  payload: Record<string, unknown>
  previousHash: string | null
  hash: string
}

export interface DeliveryEnvironmentPolicy {
  environment: DeliveryEnvironment
  dataBoundary: 'synthetic-or-redacted' | 'test-or-frozen-fixtures' | 'production-read-only'
  productionData: boolean
  writes: false
  externalNetwork: false
  requiresHumanApproval: boolean
}

export interface ReleaseArtifact {
  kind: 'requirements' | 'design' | 'evaluation'
  version: string
  path: string
  sha256: string
}

export interface ReleaseVerification {
  id: string
  kind: ReleaseVerificationKind
  status: 'passed' | 'failed'
  evidenceSha256: string
  recordedAt: string
  recordedBy: string
  command?: string
  note?: string
}

export interface ReleaseGateResult {
  id: string
  requiredFrom: Exclude<DeliveryEnvironment, 'dev'>
  status: 'passed' | 'failed' | 'pending'
  reason: string
  evidenceRef?: string
}

export interface ReleaseTransition {
  at: string
  actor: string
  action: 'created' | 'superseded' | 'verification-recorded' | 'promoted' | 'promotion-rejected' | 'frozen' | 'rollback'
  fromEnvironment?: DeliveryEnvironment
  toEnvironment?: DeliveryEnvironment
  noteHash?: string
  gateSnapshotSha256?: string
}

export interface AgentReleaseManifest {
  schemaVersion: 1
  id: string
  agentId: string
  version: string
  policyVersion: 'agent-delivery/v1'
  status: AgentReleaseStatus
  environment: DeliveryEnvironment
  active: boolean
  createdAt: string
  updatedAt: string
  sourceRevision: string
  identity: {
    sourceSha256: string
    configSha256: string
    harnessSha256: string
    toolContractSha256: string
    toolImplementations?: Array<{ name: string; path: string; sha256: string }>
    runnerKind: AgentRunnerConfig['kind']
    provider: string
    model: string
    permissionMode: 'read-only'
    externalNetwork: false
  }
  artifacts: ReleaseArtifact[]
  verifications: ReleaseVerification[]
  benchmarkRunId?: string
  probeTaskId?: string
  gates: ReleaseGateResult[]
  transitions: ReleaseTransition[]
  frozenReason?: string
  manifestSha256: string
}

export interface DeliverySnapshot {
  policyVersion: 'agent-delivery/v1'
  environments: DeliveryEnvironmentPolicy[]
  releases: AgentReleaseManifest[]
}

export interface AgentSummary {
  id: string
  name: string
  description?: string
  enabled: boolean
  runtime: 'stopped' | 'starting' | 'ready' | 'busy' | 'failed'
  runnerKind: AgentRunnerConfig['kind']
  executionKernel: string
  provider: string
  model: string
  billingSource: string
  networkSource: string
  permissionMode: 'read-only'
  externalNetwork: false
  taskKind: BusinessTaskKind
  executionMode: 'agent' | 'hybrid' | 'deterministic'
  skills: string[]
  inputModes: Array<'application/json' | 'text/plain'>
  outputModes: Array<'application/json' | 'text/plain'>
  configHash: string
  queuedTasks: number
  runningTasks: number
  lastError?: string
}

export type LogQueryEnvironment = 'production' | 'test'
export type LogQueryMode = 'latest' | 'coverage' | 'execution' | 'node'

export interface LogQuery {
  environment: LogQueryEnvironment
  mode: LogQueryMode
  appId?: string
  executionId?: string
  nodeName?: string
  limit: number
}

export interface PlatformSnapshot {
  enabled: boolean
  generatedAt: string
  configPath?: string
  configError?: string
  auditValid: boolean
  agents: AgentSummary[]
  tasks: PlatformTask[]
  benchmarkRuns: BenchmarkRun[]
  audit: AuditEvent[]
  delivery?: DeliverySnapshot
}

export interface AgentRunResult {
  sessionId?: string
  finalResponse: string
  eventCount: number
  notificationCount: number
  executionMode?: 'agent' | 'deterministic'
  modelInvoked?: boolean
  toolCallCount?: number
  measurements?: RuntimeMeasurements
  evidenceBundle?: EvidenceBundle
}

export interface EvidenceBundle {
  schemaVersion: 2
  bundleId: string
  bundleDigest: string
  taskKind: BusinessTaskKind
  observedAt: string
  source: { adapter: string; version: string; environment?: string; scope?: Record<string, unknown> }
  sourceDigest: string
  inputDigest: string
  factsDigest: string
  facts: Record<string, unknown>
  coverage: { requested: number; returned: number; complete: boolean; error?: string }
  measurements: RuntimeMeasurements
  redactions: string[]
}

export interface AgentRunner {
  start(agent: BusinessAgentConfig): Promise<void>
  run(agent: BusinessAgentConfig, prompt: string, sessionId: string, signal?: AbortSignal): Promise<AgentRunResult>
  stop(agentId: string): Promise<void>
  close(): Promise<void>
}
