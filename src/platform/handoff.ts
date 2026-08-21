import { canonicalSha256 } from './delivery.ts'

export const SANITIZED_ENVELOPE_SCHEMA_VERSION = 'sanitized-envelope/v1' as const

export interface SanitizedEnvelope<T extends Record<string, unknown>> {
  schemaVersion: typeof SANITIZED_ENVELOPE_SCHEMA_VERSION
  kind: string
  occurredAt: string
  observedAt: string
  payload: T
  payloadDigest: string
}

export interface RedactionFinding {
  path: string
  reason: string
}

const FORBIDDEN_KEYS = new Set([
  'prompt',
  'response',
  'finalresponse',
  'a2amessage',
  'authorization',
  'cookie',
  'token',
  'secret',
  'password',
  'credential',
  'bearer',
  'rawinput',
  'rawoutput',
  'rawlog',
])

const FORBIDDEN_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~-]+/i, 'bearer credential'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/i, 'credential-like value'],
  [/\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret)\s*[=:]\s*["']?[A-Za-z0-9._~-]{12,}/i, 'credential-like value'],
  [/\/Users\/[^/\s]+\//, 'absolute user path'],
  [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, 'private key material'],
]

function walk(value: unknown, path: string, findings: RedactionFinding[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${path}[${index}]`, findings))
    return
  }
  if (typeof value !== 'object' || value === null) {
    if (typeof value === 'string') {
      for (const [pattern, reason] of FORBIDDEN_VALUE_PATTERNS) if (pattern.test(value)) findings.push({ path, reason })
    }
    return
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const child = path.length === 0 ? key : `${path}.${key}`
    const normalizedKey = key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
    if (FORBIDDEN_KEYS.has(normalizedKey) || /^(?:api|access|auth|refresh|session|private)(?:key|token|secret|password|credential)$/.test(normalizedKey)) {
      findings.push({ path: child, reason: 'forbidden field' })
    }
    walk(item, child, findings)
  }
}

export function scanSanitizedPayload(value: unknown): RedactionFinding[] {
  const findings: RedactionFinding[] = []
  walk(value, '', findings)
  return findings
}

export function sealSanitizedEnvelope<T extends Record<string, unknown>>(input: {
  kind: string
  occurredAt: string
  observedAt: string
  payload: T
}): SanitizedEnvelope<T> {
  if (!/^[a-z][a-z0-9.-]{1,127}$/.test(input.kind)) throw new TypeError('envelope kind is invalid')
  if (!/^\d{4}-\d{2}-\d{2}T/.test(input.occurredAt) || !/^\d{4}-\d{2}-\d{2}T/.test(input.observedAt)) throw new TypeError('envelope timestamps must be ISO text')
  const findings = scanSanitizedPayload(input.payload)
  if (findings.length > 0) throw new TypeError(`sanitized payload rejected at ${findings.map(item => `${item.path}:${item.reason}`).join(', ')}`)
  const payload = JSON.parse(JSON.stringify(input.payload)) as T
  return {
    schemaVersion: SANITIZED_ENVELOPE_SCHEMA_VERSION,
    kind: input.kind,
    occurredAt: input.occurredAt,
    observedAt: input.observedAt,
    payload,
    payloadDigest: canonicalSha256(payload),
  }
}

export function verifySanitizedEnvelope(envelope: SanitizedEnvelope<Record<string, unknown>>): boolean {
  return envelope.schemaVersion === SANITIZED_ENVELOPE_SCHEMA_VERSION &&
    /^[a-f0-9]{64}$/.test(envelope.payloadDigest) &&
    canonicalSha256(envelope.payload) === envelope.payloadDigest &&
    scanSanitizedPayload(envelope).length === 0
}
