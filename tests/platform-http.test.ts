import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PlatformService } from '../src/platform/controller.ts'
import { startAgentPlatformHttp } from '../src/platform/http.ts'
import type { AgentReleaseManifest, PlatformSnapshot, PlatformTask } from '../src/platform/types.ts'

function serviceFixture(): { service: PlatformService; submitted: PlatformTask[]; releaseActions: string[] } {
  const submitted: PlatformTask[] = []
  const releaseActions: string[] = []
  const release: AgentReleaseManifest = {
    schemaVersion: 1,
    id: 'release-1',
    agentId: 'aibaji-log-reader',
    version: '1.0.0',
    policyVersion: 'agent-delivery/v1',
    status: 'draft',
    environment: 'dev',
    active: true,
    createdAt: '2026-08-20T00:00:00.000Z',
    updatedAt: '2026-08-20T00:00:00.000Z',
    sourceRevision: 'fixture',
    identity: {
      sourceSha256: '1'.repeat(64),
      configSha256: '2'.repeat(64),
      harnessSha256: '3'.repeat(64),
      toolContractSha256: '4'.repeat(64),
      toolImplementations: [{ name: 'fixture-tool', path: '/fixture/tool.py', sha256: '6'.repeat(64) }],
      runnerKind: 'kimi-code',
      provider: 'managed:kimi-code',
      model: 'kimi-code/k3',
      permissionMode: 'read-only',
      externalNetwork: false,
    },
    artifacts: [],
    verifications: [],
    gates: [],
    transitions: [],
    manifestSha256: '5'.repeat(64),
  }
  const snapshot = (): PlatformSnapshot => ({
    enabled: true,
    generatedAt: new Date().toISOString(),
    auditValid: true,
    agents: [{
      id: 'aibaji-log-reader', name: 'Aibaji 日志查询', enabled: true, runtime: 'ready', runnerKind: 'kimi-code',
      executionKernel: 'Kimi Code CLI', provider: 'managed:kimi-code', model: 'kimi-code/k3', billingSource: 'Kimi Code Token Plan',
      networkSource: 'Aibaji 业务日志 MCP（外部联网关闭）', permissionMode: 'read-only', externalNetwork: false,
    taskKind: 'log-query', skills: ['log-query'], inputModes: ['application/json'], outputModes: ['text/plain'],
    executionMode: 'deterministic',
      configHash: 'a'.repeat(64), queuedTasks: 0, runningTasks: 0,
    }],
    tasks: [...submitted].reverse(), benchmarkRuns: [], audit: [],
  })
  const service: PlatformService = {
    async snapshot() { return snapshot() },
    async startAgent() {}, async stopAgent() {},
    async submit(input) {
      const found = input.requestId === undefined ? undefined : submitted.find(task => task.requestId === input.requestId)
      if (found !== undefined) return found
      const task: PlatformTask = {
        id: `task-${submitted.length + 1}`, agentId: input.agentId, source: input.source ?? 'console',
        ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
        ...(input.query === undefined ? {} : { query: input.query }), prompt: input.prompt ?? 'structured query', taskKind: 'log-query', status: 'queued',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }
      submitted.push(task)
      return task
    },
    async getTask(id) { return submitted.find(task => task.id === id) },
    async getTaskByRequestId(requestId) { return submitted.find(task => task.requestId === requestId) },
    async listTasks(limit = 100, filters = {}) {
      return [...submitted].reverse().filter(task => filters.agentId === undefined || task.agentId === filters.agentId).slice(0, limit)
    },
    async cancelTask(id) {
      const task = submitted.find(item => item.id === id)
      if (task === undefined) throw new TypeError('unknown task')
      task.status = 'canceled'
      return task
    },
    async runBenchmark() { throw new Error('not used') },
    async reviewBenchmark() { throw new Error('not used') },
    async createRelease() { releaseActions.push('create'); return release },
    async recordReleaseVerification() { releaseActions.push('verification'); return release },
    async promoteRelease() { releaseActions.push('promote'); return release },
    async freezeRelease() { releaseActions.push('freeze'); return release },
    async rollbackRelease() { releaseActions.push('rollback'); return release },
    async getRelease() { return release },
    async listReleases() { releaseActions.push('list'); return [release] },
    async close() {},
  }
  return { service, submitted, releaseActions }
}

describe('agent platform HTTP API', () => {
  it('separates console sessions from A2A bearer auth and enforces idempotency', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-platform-http-'))
    const assetPath = join(root, 'console.js')
    await writeFile(assetPath, 'document.body.dataset.ready="1"')
    const fixture = serviceFixture()
    const server = await startAgentPlatformHttp({
      service: fixture.service, host: '127.0.0.1', port: 0, consoleToken: 'console-secret-1234567890',
      a2aToken: 'a2a-secret-12345678901234567890', allowedOrigins: ['https://m3-mac.tailccf079.ts.net'], assetPath,
    })
    try {
      const standardCard = await fetch(server.url + '/.well-known/agent-card.json')
      expect(standardCard.status).toBe(200)
      expect(await standardCard.json()).toMatchObject({
        name: 'Aibaji 日志查询',
        supportedInterfaces: [{ protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
        capabilities: { streaming: true, pushNotifications: false },
      })
      expect((await fetch(server.url + '/a2a/aibaji-log-reader/agent-card.json')).status).toBe(200)
      expect(await (await fetch(server.url + '/a2a/agents')).json()).toMatchObject({ agents: [{ agentId: 'aibaji-log-reader' }] })
      expect((await fetch(server.url + '/a2a/aibaji-log-reader', { method: 'POST' })).status).toBe(401)
      const health = await fetch(server.url + '/healthz')
      expect(health.status).toBe(200)
      expect(await health.json()).toMatchObject({
        status: 'ok',
        auditValid: true,
        agents: [{ id: 'aibaji-log-reader', runtime: 'ready', queuedTasks: 0, runningTasks: 0 }],
      })
      expect((await fetch(server.url + '/api/v1/agent-card')).status).toBe(401)
      const card = await fetch(server.url + '/api/v1/agent-card', { headers: { Authorization: 'Bearer a2a-secret-12345678901234567890' } })
      expect(await card.json()).toMatchObject({ capabilities: { externalNetwork: false, writes: false } })

      const query = { agentId: 'aibaji-log-reader', query: { environment: 'production', mode: 'latest', appId: '101', limit: 5 } }
      const first = await fetch(server.url + '/api/v1/log-queries', {
        method: 'POST', headers: { Authorization: 'Bearer a2a-secret-12345678901234567890', 'Content-Type': 'application/json', 'Idempotency-Key': 'request-1' }, body: JSON.stringify(query),
      })
      const second = await fetch(server.url + '/api/v1/log-queries', {
        method: 'POST', headers: { Authorization: 'Bearer a2a-secret-12345678901234567890', 'Content-Type': 'application/json', 'Idempotency-Key': 'request-1' }, body: JSON.stringify(query),
      })
      expect((await first.json() as PlatformTask).id).toBe((await second.json() as PlatformTask).id)
      expect(fixture.submitted).toHaveLength(1)

      const login = await fetch(server.url + '/api/v1/session', {
        method: 'POST', headers: { Origin: 'http://localhost:51718', 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'console-secret-1234567890' }),
      })
      const cookie = login.headers.get('set-cookie')?.split(';')[0] as string
      const { csrf } = await login.json() as { csrf: string }
      const consoleQuery = await fetch(server.url + '/api/v1/console/log-queries', {
        method: 'POST', headers: { Origin: server.url, Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(query),
      })
      expect(consoleQuery.status).toBe(202)
      const withoutCsrf = await fetch(server.url + '/api/v1/console/log-queries', {
        method: 'POST', headers: { Origin: server.url, Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(query),
      })
      expect(withoutCsrf.status).toBe(403)

      const consoleHeaders = { Origin: server.url, Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }
      const createdRelease = await fetch(server.url + '/api/v1/console/releases', {
        method: 'POST', headers: consoleHeaders, body: JSON.stringify({ agentId: 'aibaji-log-reader', version: '1.0.0', sourceRevision: 'fixture' }),
      })
      expect(createdRelease.status).toBe(201)
      expect(await createdRelease.json()).toMatchObject({ id: 'release-1', environment: 'dev' })
      expect((await fetch(server.url + '/api/v1/console/releases', { headers: { Cookie: cookie } })).status).toBe(200)
      expect((await fetch(server.url + '/api/v1/console/releases/release-1/verifications', {
        method: 'POST', headers: consoleHeaders, body: JSON.stringify({ kind: 'tests', status: 'passed', evidenceSha256: 'a'.repeat(64) }),
      })).status).toBe(200)
      expect((await fetch(server.url + '/api/v1/console/releases/release-1/promote', {
        method: 'POST', headers: consoleHeaders, body: JSON.stringify({ environment: 'eval' }),
      })).status).toBe(200)
      expect((await fetch(server.url + '/api/v1/console/releases/release-1/freeze', {
        method: 'POST', headers: consoleHeaders, body: JSON.stringify({ reason: 'fixture' }),
      })).status).toBe(200)
      expect((await fetch(server.url + '/api/v1/console/releases/release-1/rollback', {
        method: 'POST', headers: consoleHeaders, body: JSON.stringify({ reason: 'fixture' }),
      })).status).toBe(200)
      expect(fixture.releaseActions).toEqual(['create', 'list', 'verification', 'promote', 'freeze', 'rollback'])
      const externalOrigin = await fetch(server.url + '/api/v1/session', {
        method: 'POST', headers: { Origin: 'https://example.com', 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'console-secret-1234567890' }),
      })
      expect(externalOrigin.status).toBe(403)

      const tailscaleLogin = await fetch(server.url + '/api/v1/session', {
        method: 'POST', headers: { Origin: 'https://m3-mac.tailccf079.ts.net', 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'console-secret-1234567890' }),
      })
      expect(tailscaleLogin.status).toBe(200)
      expect(tailscaleLogin.headers.get('set-cookie')).toContain('Secure')
      const otherTailscaleOrigin = await fetch(server.url + '/api/v1/session', {
        method: 'POST', headers: { Origin: 'https://other.tailccf079.ts.net', 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'console-secret-1234567890' }),
      })
      expect(otherTailscaleOrigin.status).toBe(403)
    } finally {
      await server.close()
    }
  })

  it('refuses a non-loopback bind', async () => {
    const fixture = serviceFixture()
    await expect(startAgentPlatformHttp({ service: fixture.service, host: '0.0.0.0', port: 0, consoleToken: 'x', a2aToken: 'y' }))
      .rejects.toThrow('only bind to loopback')
  })

  it('rejects wildcard and path-based allowed origins', async () => {
    const fixture = serviceFixture()
    await expect(startAgentPlatformHttp({
      service: fixture.service, host: '127.0.0.1', port: 0, consoleToken: 'x', a2aToken: 'y',
      allowedOrigins: ['https://*.ts.net'],
    })).rejects.toThrow('exact HTTP(S) origins')
    await expect(startAgentPlatformHttp({
      service: fixture.service, host: '127.0.0.1', port: 0, consoleToken: 'x', a2aToken: 'y',
      allowedOrigins: ['https://m3-mac.tailccf079.ts.net/console'],
    })).rejects.toThrow('exact HTTP(S) origins')
  })
})
