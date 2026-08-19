import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runDeterministicTask } from '../src/platform/deterministic.ts'
import type { BusinessAgentConfig, PlatformTask } from '../src/platform/types.ts'

const roots: string[] = []

afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture(mode: 'success' | 'error' | 'timeout'): Promise<BusinessAgentConfig> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fleet-deterministic-'))
  roots.push(root)
  const server = join(root, 'mcp-server.mjs')
  await writeFile(server, `
let body = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { body += chunk })
process.stdin.on('end', () => {
  if (${JSON.stringify(mode)} === 'timeout') return
  const request = body.split(/\\r?\\n/).map(line => { try { return JSON.parse(line) } catch { return null } }).find(item => item && item.id === 2)
  if (${JSON.stringify(mode)} === 'error') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request?.id ?? 2, error: { code: -32000, message: 'fixture failure' } }) + '\\n')
    return
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request?.id ?? 2, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, stdout: 'executionId=exec-123 status=1\\nexecution_id=exec-456 status=0' }) }] } }) + '\\n')
})
`)
  const agentFile = join(root, 'agent.md')
  await writeFile(agentFile, '---\nname: fixture\ndescription: fixture\ntools: []\n---\nfixture\n')
  return {
    id: 'aibaji-log-reader', name: '日志查询', enabled: true, executionMode: 'deterministic', taskKind: 'log-query',
    skills: ['log-query'], inputModes: ['application/json'], outputModes: ['text/plain'],
    runner: {
      kind: 'kimi-code', command: process.execPath, args: [], cwd: root, kimiHome: root, agentFile, model: 'kimi-code/k3',
      requestTimeoutMs: 1000, envAllowlist: [], allowedTools: ['mcp__aibaji-ops__read_logs'], autostart: false,
      mcpServers: [{ name: 'aibaji-ops', command: process.execPath, args: [server], env: {}, enabledTools: ['read_logs'], startupTimeoutMs: 1000, toolTimeoutMs: mode === 'timeout' ? 20 : 1000 }],
    },
    permissions: { mode: 'read-only', externalNetwork: false }, benchmarkPath: join(root, 'benchmark.yml'),
  }
}

function task(input: Record<string, unknown>): PlatformTask {
  return { id: 'task-1', agentId: 'aibaji-log-reader', source: 'console', taskKind: 'log-query', query: input as unknown as NonNullable<PlatformTask['query']>, prompt: 'fixture', status: 'running', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() }
}

describe('deterministic execution adapters', () => {
  it('calls the read_logs MCP tool, extracts facts, and never creates a model session', async () => {
    const agent = await fixture('success')
    const result = await runDeterministicTask(agent, task({ environment: 'production', mode: 'latest', appId: '101', limit: 2 }))
    expect(result).toMatchObject({ executionMode: 'deterministic', modelInvoked: false, toolCallCount: 1 })
    expect(result?.sessionId).toBeUndefined()
    expect(result?.evidenceBundle?.facts).toMatchObject({ executionIds: ['exec-123', 'exec-456'], statusCounts: { '0': 1, '1': 1 } })
    expect(result?.finalResponse).toContain('exec-123, exec-456')
  })

  it('asks for bounded scope without a tool or model call when query data is missing', async () => {
    const agent = await fixture('success')
    const { query: _query, ...withoutQuery } = task({})
    const result = await runDeterministicTask(agent, withoutQuery)
    expect(result).toMatchObject({ executionMode: 'deterministic', modelInvoked: false, toolCallCount: 0, evidenceBundle: { source: { adapter: 'input-validation' }, coverage: { complete: false } } })
    expect(result?.finalResponse).toMatch(/(app_id|WF|范围)/)
  })

  it('fails closed on an MCP JSON-RPC error', async () => {
    const agent = await fixture('error')
    await expect(runDeterministicTask(agent, task({ environment: 'test', mode: 'coverage', appId: '101', limit: 1 }))).rejects.toThrow('MCP returned no text result')
  })

  it('enforces the tool timeout and responds to cancellation', async () => {
    const agent = await fixture('timeout')
    await expect(runDeterministicTask(agent, task({ environment: 'production', mode: 'latest', appId: '101', limit: 1 }))).rejects.toThrow('timed out')
    const controller = new AbortController()
    const pending = runDeterministicTask(agent, task({ environment: 'production', mode: 'latest', appId: '101', limit: 1 }), controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow('canceled')
  })

  it('computes a closed cost fixture without model invocation, including zero-token bounds', async () => {
    const agent = { ...(await fixture('success')), taskKind: 'cost-audit' as const, executionMode: 'hybrid' as const }
    const result = await runDeterministicTask(agent, {
      ...task({}), taskKind: 'cost-audit', input: { environment: 'production', appId: '101', windowStart: '2026-08-01T00:00:00.000Z', windowEnd: '2026-08-02T00:00:00.000Z', timezone: 'Asia/Shanghai', fixture: { calls: 0, peakCalls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, prices: { currency: 'USD', snapshotId: 'fixture-1', inputMissPerMillion: 1, cachedInputPerMillion: 0.1, outputPerMillion: 2 } } },
    })
    expect(result).toMatchObject({ executionMode: 'deterministic', modelInvoked: false })
    expect(result?.evidenceBundle?.facts).toMatchObject({ cacheHitRate: 0, savingRate: 0, peakTrafficShare: 0, actualCost: 0 })
  })
})
