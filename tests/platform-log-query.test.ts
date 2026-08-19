import { describe, expect, it } from 'vitest'
import { buildLogQueryPrompt, parseLogQuery } from '../src/platform/log-query.ts'

describe('structured Aibaji log queries', () => {
  it('accepts the four closed query modes and builds a bounded prompt', () => {
    expect(parseLogQuery({ environment: 'production', mode: 'latest', appId: '101', limit: 20 }))
      .toEqual({ environment: 'production', mode: 'latest', appId: '101', limit: 20 })
    expect(parseLogQuery({ environment: 'test', mode: 'coverage', appId: '29' }))
      .toEqual({ environment: 'test', mode: 'coverage', appId: '29', limit: 10 })
    expect(parseLogQuery({ environment: 'production', mode: 'execution', executionId: 'exec-123', limit: 1 }))
      .toEqual({ environment: 'production', mode: 'execution', executionId: 'exec-123', limit: 1 })
    const node = parseLogQuery({ environment: 'production', mode: 'node', appId: '101', nodeName: 'N1', limit: 5 })
    expect(buildLogQueryPrompt(node)).toContain('只能调用 mcp__aibaji-ops__read_logs')
    expect(buildLogQueryPrompt(node)).toContain('不得访问外部互联网')
  })

  it('rejects ambiguous identifiers and unknown fields', () => {
    expect(() => parseLogQuery({ environment: 'production', mode: 'execution', appId: '101' })).toThrow('executionId is required')
    expect(() => parseLogQuery({ environment: 'production', mode: 'node', appId: '101' })).toThrow('nodeName is required')
    expect(() => parseLogQuery({ environment: 'production', mode: 'latest', appId: '101', url: 'https://example.com' })).toThrow('unsupported fields')
  })
})
