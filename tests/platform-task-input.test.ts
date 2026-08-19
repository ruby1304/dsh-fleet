import { describe, expect, it } from 'vitest'
import { parseTaskInput } from '../src/platform/task-input.ts'
import type { BusinessTaskKind } from '../src/platform/types.ts'

interface ContractCase {
  kind: BusinessTaskKind
  valid: Record<string, unknown>
  missing: Record<string, unknown>
  missingError: string
  boundary: Record<string, unknown>
  boundaryError: string
}

const contracts: ContractCase[] = [
  {
    kind: 'log-query',
    valid: { environment: 'production', mode: 'latest', appId: '101', limit: 20 },
    missing: { environment: 'production', mode: 'latest', limit: 20 },
    missingError: 'query.appId is required for latest mode',
    boundary: { environment: 'production', mode: 'latest', appId: '101', limit: 101 },
    boundaryError: 'query.limit must be an integer between 1 and 100',
  },
  {
    kind: 'incident-triage',
    valid: { environment: 'production', appId: '101', executionId: 'exec-1', symptom: '模型节点超时' },
    missing: { environment: 'production', appId: '101', symptom: '模型节点超时' },
    missingError: 'incident input requires executionId or a bounded time window',
    boundary: {
      environment: 'production', appId: '101', symptom: '模型节点超时',
      windowStart: '2026-08-01T00:00:00.000Z', windowEnd: '2026-08-02T00:00:00.001Z',
    },
    boundaryError: 'time window is invalid or too large',
  },
  {
    kind: 'cost-audit',
    valid: {
      environment: 'production', appId: '101', nodeName: 'N1',
      windowStart: '2026-08-01T00:00:00.000Z', windowEnd: '2026-08-02T00:00:00.000Z', timezone: 'Asia/Shanghai',
    },
    missing: {
      environment: 'production', appId: '101',
      windowStart: '2026-08-01T00:00:00.000Z', windowEnd: '2026-08-02T00:00:00.000Z',
    },
    missingError: 'timezone must be a trimmed string of at most 64 characters',
    boundary: {
      environment: 'production', appId: '101',
      windowStart: '2026-08-01T00:00:00.000Z', windowEnd: '2026-09-01T00:00:00.001Z', timezone: 'Asia/Shanghai',
    },
    boundaryError: 'time window is invalid or too large',
  },
  {
    kind: 'quality-review',
    valid: {
      environment: 'test', appId: '101', executionIds: ['exec-1', 'exec-2'],
      dimensions: ['grounding', 'continuity', 'privacy'],
    },
    missing: { environment: 'test', appId: '101', executionIds: ['exec-1'] },
    missingError: 'dimensions contains an unsupported quality dimension',
    boundary: {
      environment: 'test', appId: '101',
      executionIds: Array.from({ length: 21 }, (_, index) => `exec-${index + 1}`),
      dimensions: ['grounding'],
    },
    boundaryError: 'executionIds must contain between 1 and 20 identifiers',
  },
]

describe('business task input contracts', () => {
  it.each(contracts)('accepts a closed, bounded $kind input', ({ kind, valid }) => {
    expect(parseTaskInput(kind, valid)).toMatchObject(valid)
  })

  it.each(contracts)('rejects missing required fields for $kind', ({ kind, missing, missingError }) => {
    expect(() => parseTaskInput(kind, missing)).toThrow(missingError)
  })

  it.each(contracts)('rejects unknown fields for $kind', ({ kind, valid }) => {
    expect(() => parseTaskInput(kind, { ...valid, injectedCommand: 'run arbitrary tool' })).toThrow('unsupported fields')
  })

  it.each(contracts)('rejects an out-of-bounds window or collection for $kind', ({ kind, boundary, boundaryError }) => {
    expect(() => parseTaskInput(kind, boundary)).toThrow(boundaryError)
  })

  it('bounds cost fixture source coverage to a real ratio', () => {
    const input = {
      environment: 'production', appId: '101', windowStart: '2026-08-01T00:00:00.000Z', windowEnd: '2026-08-02T00:00:00.000Z', timezone: 'Asia/Shanghai',
      fixture: { calls: 1, peakCalls: 1, inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, sourceCoverage: 1.1, prices: { currency: 'USD', snapshotId: 'fixture-1', inputMissPerMillion: 1, cachedInputPerMillion: 0.1, outputPerMillion: 2 } },
    }
    expect(() => parseTaskInput('cost-audit', input)).toThrow('fixture.sourceCoverage must be a number between 0 and 1')
  })
})
