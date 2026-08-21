import { createHash } from 'node:crypto'
import { canonicalSha256 } from './delivery.ts'
import { scanSanitizedPayload } from './handoff.ts'
import type { BusinessTaskKind, EvidenceBundle, RuntimeMeasurement, RuntimeMeasurements } from './types.ts'

export const EVIDENCE_BUNDLE_SCHEMA_VERSION = 2 as const

export const EVIDENCE_BUNDLE_REDACTIONS = [
  'credentials',
  'member_id',
  'raw_inputs',
  'raw_outputs',
  'session_id',
  'user_id',
] as const

export interface CreateEvidenceBundleInput {
  taskKind: BusinessTaskKind
  observedAt: string
  source: EvidenceBundle['source']
  sourceBytes: string | Buffer
  canonicalInput: Record<string, unknown>
  facts: Record<string, unknown>
  coverage: EvidenceBundle['coverage']
  measurements: RuntimeMeasurements
}

const DIGEST = /^[a-f0-9]{64}$/
const LOGICAL_REF = /^(?:provider|runner|fixture|record):\/\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/
const REASON = /^[a-z][a-z0-9-]{2,127}$/
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/

function fail(message: string): never {
  throw new TypeError(message)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function exact(value: unknown, field: string, required: readonly string[], optional: readonly string[] = []): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${field} must be an object`)
  const allowed = new Set([...required, ...optional])
  const unknown = Object.keys(value as Record<string, unknown>).find(key => !allowed.has(key))
  if (unknown !== undefined) fail(`${field} has unknown field ${unknown}`)
  const missing = required.find(key => !Object.hasOwn(value as object, key))
  if (missing !== undefined) fail(`${field} is missing ${missing}`)
}

function digest(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !DIGEST.test(value)) fail(`${field} must be a SHA-256 digest`)
}

function nonNegativeInteger(value: unknown, field: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(`${field} must be a non-negative safe integer`)
}

function iso(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail(`${field} must be a canonical ISO timestamp`)
}

function measurementEnvelope(value: unknown, field: string): 'available' | 'unavailable' | 'not-applicable' {
  exact(value, field, ['status'], ['value', 'sourceRef', 'reasonCode'])
  if (value.status === 'available') {
    exact(value, field, ['status', 'value', 'sourceRef'])
    if (typeof value.sourceRef !== 'string' || !LOGICAL_REF.test(value.sourceRef) || value.sourceRef.includes('..')) fail(`${field}.sourceRef is invalid`)
    return 'available'
  }
  if (value.status === 'unavailable' || value.status === 'not-applicable') {
    exact(value, field, ['status', 'reasonCode'])
    if (typeof value.reasonCode !== 'string' || !REASON.test(value.reasonCode)) fail(`${field}.reasonCode is invalid`)
    return value.status
  }
  fail(`${field}.status is invalid`)
}

function countMeasurement(value: unknown, field: string): void {
  if (measurementEnvelope(value, field) !== 'available') return
  exact(value.value, `${field}.value`, ['count'])
  nonNegativeInteger(value.value.count, `${field}.value.count`)
}

function toolMeasurement(value: unknown, field: string): void {
  if (measurementEnvelope(value, field) !== 'available') return
  exact(value.value, `${field}.value`, ['count', 'names'])
  nonNegativeInteger(value.value.count, `${field}.value.count`)
  if (!Array.isArray(value.value.names)) fail(`${field}.value.names must be an array`)
  value.value.names.forEach((name, index) => {
    if (typeof name !== 'string' || !ID.test(name)) fail(`${field}.value.names[${index}] is invalid`)
  })
  if (new Set(value.value.names).size !== value.value.names.length || value.value.names.length > value.value.count) fail(`${field}.value.names do not match the call count`)
}

function usageMeasurement(value: unknown, field: string): void {
  if (measurementEnvelope(value, field) !== 'available') return
  exact(value.value, `${field}.value`, ['inputTokens', 'cachedInputTokens', 'outputTokens'])
  for (const key of ['inputTokens', 'cachedInputTokens', 'outputTokens'] as const) nonNegativeInteger(value.value[key], `${field}.value.${key}`)
  if (value.value.cachedInputTokens > value.value.inputTokens) fail(`${field}.value.cachedInputTokens exceeds inputTokens`)
}

function costMeasurement(value: unknown, field: string): void {
  if (measurementEnvelope(value, field) !== 'available') return
  exact(value.value, `${field}.value`, ['amountMinor', 'currency'])
  if (typeof value.value.amountMinor !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(value.value.amountMinor)) fail(`${field}.value.amountMinor is invalid`)
  if (typeof value.value.currency !== 'string' || !/^[A-Z]{3}$/.test(value.value.currency)) fail(`${field}.value.currency is invalid`)
}

export function assertRuntimeMeasurements(value: unknown): asserts value is RuntimeMeasurements {
  exact(value, 'measurements', ['modelInvocations', 'toolCalls', 'usage', 'cost', 'runnerRetries'])
  countMeasurement(value.modelInvocations, 'measurements.modelInvocations')
  toolMeasurement(value.toolCalls, 'measurements.toolCalls')
  usageMeasurement(value.usage, 'measurements.usage')
  costMeasurement(value.cost, 'measurements.cost')
  countMeasurement(value.runnerRetries, 'measurements.runnerRetries')
}

export function deterministicRuntimeMeasurements(toolNames: string[]): RuntimeMeasurements {
  const unique = [...new Set(toolNames)]
  unique.forEach((name, index) => {
    if (!ID.test(name)) fail(`toolNames[${index}] is invalid`)
  })
  return {
    modelInvocations: { status: 'available', value: { count: 0 }, sourceRef: 'runner://deterministic' },
    toolCalls: { status: 'available', value: { count: toolNames.length, names: unique }, sourceRef: 'runner://deterministic' },
    usage: { status: 'not-applicable', reasonCode: 'no-model-invocation' },
    cost: { status: 'not-applicable', reasonCode: 'no-billable-provider-call' },
    runnerRetries: { status: 'available', value: { count: 0 }, sourceRef: 'runner://deterministic' },
  }
}

export function unavailableAgentRuntimeMeasurements(): RuntimeMeasurements {
  return {
    modelInvocations: { status: 'unavailable', reasonCode: 'provider-request-count-not-exposed' },
    toolCalls: { status: 'unavailable', reasonCode: 'harness-tool-call-count-not-exposed' },
    usage: { status: 'unavailable', reasonCode: 'provider-usage-not-exposed' },
    cost: { status: 'unavailable', reasonCode: 'provider-cost-not-exposed' },
    runnerRetries: { status: 'unavailable', reasonCode: 'harness-retry-count-not-exposed' },
  }
}

export function createEvidenceBundle(input: CreateEvidenceBundleInput): EvidenceBundle {
  const body = {
    schemaVersion: EVIDENCE_BUNDLE_SCHEMA_VERSION,
    taskKind: input.taskKind,
    observedAt: input.observedAt,
    source: clone(input.source),
    sourceDigest: createHash('sha256').update(input.sourceBytes).digest('hex'),
    inputDigest: canonicalSha256(input.canonicalInput),
    factsDigest: canonicalSha256(input.facts),
    facts: clone(input.facts),
    coverage: clone(input.coverage),
    measurements: clone(input.measurements),
    redactions: [...EVIDENCE_BUNDLE_REDACTIONS],
  }
  const bundleDigest = canonicalSha256(body)
  const bundle: EvidenceBundle = {
    ...body,
    bundleId: `evidence-${bundleDigest.slice(0, 40)}`,
    bundleDigest,
  }
  assertEvidenceBundle(bundle)
  return bundle
}

export function assertEvidenceBundle(value: unknown): asserts value is EvidenceBundle {
  exact(value, 'bundle', ['schemaVersion', 'bundleId', 'bundleDigest', 'taskKind', 'observedAt', 'source', 'sourceDigest', 'inputDigest', 'factsDigest', 'facts', 'coverage', 'measurements', 'redactions'])
  if (value.schemaVersion !== EVIDENCE_BUNDLE_SCHEMA_VERSION) fail('bundle.schemaVersion is unsupported')
  if (value.taskKind !== 'log-query' && value.taskKind !== 'incident-triage' && value.taskKind !== 'cost-audit' && value.taskKind !== 'quality-review') fail('bundle.taskKind is invalid')
  iso(value.observedAt, 'bundle.observedAt')
  exact(value.source, 'bundle.source', ['adapter', 'version'], ['environment', 'scope'])
  if (typeof value.source.adapter !== 'string' || !ID.test(value.source.adapter) || typeof value.source.version !== 'string' || !ID.test(value.source.version)) fail('bundle.source identity is invalid')
  if (value.source.environment !== undefined && (typeof value.source.environment !== 'string' || !ID.test(value.source.environment))) fail('bundle.source.environment is invalid')
  if (value.source.scope !== undefined) exact(value.source.scope, 'bundle.source.scope', [], Object.keys(value.source.scope as object))
  for (const field of ['sourceDigest', 'inputDigest', 'factsDigest', 'bundleDigest'] as const) digest(value[field], `bundle.${field}`)
  if (typeof value.facts !== 'object' || value.facts === null || Array.isArray(value.facts)) fail('bundle.facts must be an object')
  exact(value.coverage, 'bundle.coverage', ['requested', 'returned', 'complete'], ['error'])
  nonNegativeInteger(value.coverage.requested, 'bundle.coverage.requested')
  nonNegativeInteger(value.coverage.returned, 'bundle.coverage.returned')
  if (value.coverage.returned > value.coverage.requested || typeof value.coverage.complete !== 'boolean') fail('bundle.coverage cardinality is invalid')
  if (value.coverage.error !== undefined && (typeof value.coverage.error !== 'string' || value.coverage.error.length === 0 || value.coverage.error.length > 256)) fail('bundle.coverage.error is invalid')
  assertRuntimeMeasurements(value.measurements)
  if (!Array.isArray(value.redactions) || !value.redactions.every(item => typeof item === 'string') || canonicalSha256([...value.redactions].sort()) !== canonicalSha256([...EVIDENCE_BUNDLE_REDACTIONS].sort())) fail('bundle.redactions are incomplete')
  if (scanSanitizedPayload(value).length > 0) fail('bundle redaction scan failed')
  if (value.factsDigest !== canonicalSha256(value.facts)) fail('bundle.factsDigest is invalid')
  const { bundleId, bundleDigest, ...body } = value as EvidenceBundle
  if (bundleDigest !== canonicalSha256(body) || bundleId !== `evidence-${bundleDigest.slice(0, 40)}`) fail('bundle content address is invalid')
}

export function verifyEvidenceBundle(value: unknown): value is EvidenceBundle {
  try { assertEvidenceBundle(value); return true } catch { return false }
}

export function measurementStatus<T>(measurement: RuntimeMeasurement<T>): RuntimeMeasurement<T>['status'] {
  return measurement.status
}
