import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import express, { type Express } from 'express'
import { createPlatformA2AAdapter } from './a2a.ts'
import { createControllerA2AService } from './a2a-service.ts'
import { parseLogQuery } from './log-query.ts'
import type { PlatformService } from './controller.ts'
import type { DeliveryEnvironment, PlatformSnapshot, PlatformTask, ReleaseVerificationKind } from './types.ts'

const MAX_BODY_BYTES = 32 * 1024
const SESSION_TTL_MS = 24 * 60 * 60 * 1000

interface Session {
  csrf: string
  expiresAt: number
}

export interface AgentPlatformHttpOptions {
  service: PlatformService
  host: string
  port: number
  consoleToken: string
  a2aToken: string
  allowedOrigins?: string[]
  assetPath?: string
  publicOrigin?: string
}

export interface AgentPlatformHttpServer {
  url: string
  close(): Promise<void>
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, field + ' must be an object')
  return value as Record<string, unknown>
}

function closed(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const allowed = new Set(keys)
  const unknown = Object.keys(value).filter(key => !allowed.has(key))
  if (unknown.length > 0) throw new HttpError(400, field + ' has unsupported fields: ' + unknown.join(', '))
}

function requiredText(value: unknown, field: string, maximum = 128): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value !== value.trim() || value.length > maximum) {
    throw new HttpError(400, `${field} must be a trimmed string of at most ${maximum} characters`)
  }
  return value
}

function equalSecret(actual: string | undefined, expected: string): boolean {
  if (actual === undefined) return false
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function isLoopbackOrigin(value: string | undefined): boolean {
  if (value === undefined) return false
  try {
    const origin = new URL(value)
    return origin.protocol === 'http:' &&
      (origin.hostname === 'localhost' || origin.hostname === '127.0.0.1' || origin.hostname === '[::1]')
  } catch {
    return false
  }
}

function exactOrigins(values: string[] | undefined): Set<string> {
  const result = new Set<string>()
  for (const value of values ?? []) {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new TypeError('allowedOrigins must contain valid HTTP(S) origins')
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== value || url.hostname.includes('*')) {
      throw new TypeError('allowedOrigins must contain exact HTTP(S) origins without paths, queries, fragments, or wildcards')
    }
    result.add(value)
  }
  return result
}

function isAllowedConsoleOrigin(value: string | undefined, allowedOrigins: Set<string>): boolean {
  return isLoopbackOrigin(value) || (value !== undefined && allowedOrigins.has(value))
}

function securityHeaders(response: ServerResponse): void {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
}

function json(response: ServerResponse, status: number, value: unknown): void {
  securityHeaders(response)
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.end(JSON.stringify(value))
}

function html(response: ServerResponse): void {
  securityHeaders(response)
  response.statusCode = 200
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>Aibaji 业务 Agent</title></head>
<body><div id="root"></div><script type="module" src="/platform-console.js"></script></body></html>`)
}

async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new HttpError(415, 'content-type must be application/json')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const item = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += item.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'request body exceeds 32768 bytes')
    chunks.push(item)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new HttpError(400, 'request body must contain valid JSON')
  }
}

function cookie(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=')
    if (key === name) return value.join('=')
  }
  return undefined
}

function publicTask(task: PlatformTask): PlatformTask {
  return task
}

function consoleSnapshot(snapshot: PlatformSnapshot): PlatformSnapshot {
  return snapshot
}

export async function startAgentPlatformHttp(options: AgentPlatformHttpOptions): Promise<AgentPlatformHttpServer> {
  if (options.host !== '127.0.0.1' && options.host !== '::1' && options.host !== 'localhost') {
    throw new TypeError('agent platform V1 may only bind to loopback')
  }
  const sessions = new Map<string, Session>()
  const sseResponses = new Set<ServerResponse>()
  const allowedOrigins = exactOrigins(options.allowedOrigins)
  const assetPath = options.assetPath ?? fileURLToPath(new URL('./platform-console.js', import.meta.url))
  const hostForUrl = options.host === '::1' ? '[::1]' : options.host
  const expectedOrigin = (port: number): string => `http://${hostForUrl}:${port}`
  let a2aApp: Express | undefined

  const server = createServer(async (request, response) => {
    try {
      const address = server.address() as AddressInfo
      const origin = expectedOrigin(address.port)
      const url = new URL(request.url ?? '/', origin)
      const method = request.method ?? 'GET'
      if (url.pathname === '/.well-known/agent-card.json' || url.pathname.startsWith('/a2a/')) {
        if (a2aApp === undefined) throw new HttpError(503, 'A2A service is starting')
        a2aApp(request, response)
        return
      }
      const bearer = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7) : undefined
      const isA2a = equalSecret(bearer, options.a2aToken)
      const sessionId = cookie(request, 'aibaji_agent_session')
      const session = sessionId === undefined ? undefined : sessions.get(sessionId)
      const isConsole = session !== undefined && session.expiresAt > Date.now()

      if (method === 'GET' && url.pathname === '/') return html(response)
      if (method === 'GET' && url.pathname === '/healthz') {
        const snapshot = await options.service.snapshot()
        const healthy = snapshot.enabled && snapshot.configError === undefined && snapshot.auditValid && snapshot.agents.every(agent => agent.runtime !== 'failed')
        return json(response, healthy ? 200 : 503, {
          status: healthy ? 'ok' : 'degraded',
          generatedAt: snapshot.generatedAt,
          auditValid: snapshot.auditValid,
          agents: snapshot.agents.map(agent => ({
            id: agent.id,
            runtime: agent.runtime,
            configHash: agent.configHash,
            queuedTasks: agent.queuedTasks,
            runningTasks: agent.runningTasks,
          })),
          ...(snapshot.configError === undefined ? {} : { configError: snapshot.configError }),
        })
      }
      if (method === 'GET' && url.pathname === '/favicon.ico') {
        securityHeaders(response)
        response.statusCode = 204
        response.end()
        return
      }
      if (method === 'GET' && url.pathname === '/platform-console.js') {
        securityHeaders(response)
        response.statusCode = 200
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        response.end(await readFile(assetPath))
        return
      }
      if (method === 'POST' && url.pathname === '/api/v1/session') {
        if (!isAllowedConsoleOrigin(request.headers.origin, allowedOrigins)) throw new HttpError(403, 'origin is not allowed')
        const payload = record(await body(request), 'session request')
        closed(payload, ['token'], 'session request')
        if (!equalSecret(typeof payload.token === 'string' ? payload.token : undefined, options.consoleToken)) throw new HttpError(401, 'invalid console token')
        const id = randomBytes(32).toString('base64url')
        const csrf = randomBytes(24).toString('base64url')
        sessions.set(id, { csrf, expiresAt: Date.now() + SESSION_TTL_MS })
        const secure = request.headers.origin?.startsWith('https://') === true ? '; Secure' : ''
        response.setHeader('Set-Cookie', `aibaji_agent_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${secure}`)
        return json(response, 200, { csrf })
      }
      if (method === 'GET' && url.pathname === '/api/v1/session') {
        if (!isConsole) throw new HttpError(401, 'console session required')
        return json(response, 200, { csrf: session.csrf })
      }

      const consoleRoute = url.pathname.startsWith('/api/v1/console/')
      if (consoleRoute) {
        if (!isConsole) throw new HttpError(401, 'console session required')
        if (method !== 'GET') {
          if (!isAllowedConsoleOrigin(request.headers.origin, allowedOrigins)) throw new HttpError(403, 'origin is not allowed')
          if (!equalSecret(typeof request.headers['x-csrf-token'] === 'string' ? request.headers['x-csrf-token'] : undefined, session.csrf)) {
            throw new HttpError(403, 'valid CSRF token required')
          }
        }
        if (method === 'GET' && url.pathname === '/api/v1/console/snapshot') return json(response, 200, consoleSnapshot(await options.service.snapshot()))
        if (method === 'POST' && url.pathname === '/api/v1/console/log-queries') {
          const payload = record(await body(request), 'log query request')
          closed(payload, ['agentId', 'query', 'requestId'], 'log query request')
          const task = await options.service.submit({
            agentId: requiredText(payload.agentId, 'agentId'),
            query: parseLogQuery(payload.query),
            source: 'console',
            ...(payload.requestId === undefined ? {} : { requestId: requiredText(payload.requestId, 'requestId') }),
          })
          return json(response, 202, publicTask(task))
        }
        if (method === 'POST' && url.pathname === '/api/v1/console/tasks') {
          const payload = record(await body(request), 'task request')
          closed(payload, ['agentId', 'data', 'requestId'], 'task request')
          const task = await options.service.submit({
            agentId: requiredText(payload.agentId, 'agentId'),
            data: record(payload.data, 'data'),
            source: 'console',
            ...(payload.requestId === undefined ? {} : { requestId: requiredText(payload.requestId, 'requestId') }),
          })
          return json(response, 202, publicTask(task))
        }
        const cancelTask = /^\/api\/v1\/console\/tasks\/([^/]+)\/cancel$/.exec(url.pathname)
        if (method === 'POST' && cancelTask?.[1] !== undefined) {
          return json(response, 200, publicTask(await options.service.cancelTask(decodeURIComponent(cancelTask[1]), 'console')))
        }
        const agentAction = /^\/api\/v1\/console\/agents\/([^/]+)\/(start|stop)$/.exec(url.pathname)
        if (method === 'POST' && agentAction?.[1] !== undefined && agentAction[2] !== undefined) {
          const agentId = decodeURIComponent(agentAction[1])
          if (agentAction[2] === 'start') await options.service.startAgent(agentId)
          else await options.service.stopAgent(agentId)
          return json(response, 200, await options.service.snapshot())
        }
        if (method === 'POST' && url.pathname === '/api/v1/console/benchmarks') {
          const payload = record(await body(request), 'benchmark request')
          closed(payload, ['agentId'], 'benchmark request')
          return json(response, 202, await options.service.runBenchmark(requiredText(payload.agentId, 'agentId')))
        }
        const review = /^\/api\/v1\/console\/benchmarks\/([^/]+)\/review$/.exec(url.pathname)
        if (method === 'POST' && review?.[1] !== undefined) {
          const payload = record(await body(request), 'benchmark review request')
          closed(payload, ['decision', 'note'], 'benchmark review request')
          if (payload.decision !== 'accepted' && payload.decision !== 'rejected') throw new HttpError(400, 'decision must equal accepted or rejected')
          if (typeof payload.note !== 'string' || payload.note.length > 2000) throw new HttpError(400, 'note must be a string of at most 2000 characters')
          return json(response, 200, await options.service.reviewBenchmark(decodeURIComponent(review[1]), payload.decision, payload.note))
        }
        if (method === 'GET' && url.pathname === '/api/v1/console/releases') {
          const limit = Number(url.searchParams.get('limit') ?? '50')
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, 'limit must be an integer between 1 and 100')
          const agentId = url.searchParams.get('agentId') ?? undefined
          return json(response, 200, { items: await options.service.listReleases(limit, agentId) })
        }
        if (method === 'POST' && url.pathname === '/api/v1/console/releases') {
          const payload = record(await body(request), 'release request')
          closed(payload, ['agentId', 'version', 'sourceRevision'], 'release request')
          return json(response, 201, await options.service.createRelease(
            requiredText(payload.agentId, 'agentId'),
            requiredText(payload.version, 'version'),
            requiredText(payload.sourceRevision, 'sourceRevision'),
            'console',
          ))
        }
        const releaseVerification = /^\/api\/v1\/console\/releases\/([^/]+)\/verifications$/.exec(url.pathname)
        if (method === 'POST' && releaseVerification?.[1] !== undefined) {
          const payload = record(await body(request), 'release verification request')
          closed(payload, ['kind', 'status', 'evidenceSha256', 'command', 'note'], 'release verification request')
          if (payload.kind !== 'tests' && payload.kind !== 'build' && payload.kind !== 'shadow-scorecard') throw new HttpError(400, 'verification kind is unsupported')
          if (payload.status !== 'passed' && payload.status !== 'failed') throw new HttpError(400, 'verification status must equal passed or failed')
          return json(response, 200, await options.service.recordReleaseVerification(decodeURIComponent(releaseVerification[1]), {
            kind: payload.kind as ReleaseVerificationKind,
            status: payload.status,
            evidenceSha256: requiredText(payload.evidenceSha256, 'evidenceSha256', 64),
            ...(payload.command === undefined ? {} : { command: requiredText(payload.command, 'command', 500) }),
            ...(payload.note === undefined ? {} : { note: requiredText(payload.note, 'note', 2000) }),
          }, 'console'))
        }
        const releasePromotion = /^\/api\/v1\/console\/releases\/([^/]+)\/promote$/.exec(url.pathname)
        if (method === 'POST' && releasePromotion?.[1] !== undefined) {
          const payload = record(await body(request), 'release promotion request')
          closed(payload, ['environment', 'benchmarkRunId', 'probeTaskId', 'note'], 'release promotion request')
          if (payload.environment !== 'dev' && payload.environment !== 'eval' && payload.environment !== 'shadow' && payload.environment !== 'production') throw new HttpError(400, 'delivery environment is unsupported')
          return json(response, 200, await options.service.promoteRelease(decodeURIComponent(releasePromotion[1]), {
            environment: payload.environment as DeliveryEnvironment,
            ...(payload.benchmarkRunId === undefined ? {} : { benchmarkRunId: requiredText(payload.benchmarkRunId, 'benchmarkRunId') }),
            ...(payload.probeTaskId === undefined ? {} : { probeTaskId: requiredText(payload.probeTaskId, 'probeTaskId') }),
            ...(payload.note === undefined ? {} : { note: requiredText(payload.note, 'note', 2000) }),
          }, 'console'))
        }
        const releaseFreeze = /^\/api\/v1\/console\/releases\/([^/]+)\/freeze$/.exec(url.pathname)
        if (method === 'POST' && releaseFreeze?.[1] !== undefined) {
          const payload = record(await body(request), 'release freeze request')
          closed(payload, ['reason'], 'release freeze request')
          return json(response, 200, await options.service.freezeRelease(decodeURIComponent(releaseFreeze[1]), requiredText(payload.reason, 'reason', 2000), 'console'))
        }
        const releaseRollback = /^\/api\/v1\/console\/releases\/([^/]+)\/rollback$/.exec(url.pathname)
        if (method === 'POST' && releaseRollback?.[1] !== undefined) {
          const payload = record(await body(request), 'release rollback request')
          closed(payload, ['reason'], 'release rollback request')
          return json(response, 200, await options.service.rollbackRelease(decodeURIComponent(releaseRollback[1]), requiredText(payload.reason, 'reason', 2000), 'console'))
        }
        if (method === 'GET' && url.pathname === '/api/v1/console/events') {
          securityHeaders(response)
          response.statusCode = 200
          response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
          response.setHeader('Connection', 'keep-alive')
          response.write(`event: snapshot\ndata: ${JSON.stringify(await options.service.snapshot())}\n\n`)
          sseResponses.add(response)
          const timer = setInterval(async () => {
            if (!response.writableEnded) response.write(`event: snapshot\ndata: ${JSON.stringify(await options.service.snapshot())}\n\n`)
          }, 2000)
          request.once('close', () => { clearInterval(timer); sseResponses.delete(response) })
          return
        }
        throw new HttpError(404, 'console endpoint not found')
      }

      if (!isA2a) throw new HttpError(401, 'valid A2A bearer token required')
      if (method === 'GET' && url.pathname === '/api/v1/agent-card') {
        const snapshot = await options.service.snapshot()
        return json(response, 200, {
          schemaVersion: 1,
          id: 'aibaji-log-agent',
          name: 'Aibaji 日志 Agent',
          description: '只读查询 Aibaji production/test 业务日志',
          capabilities: { streaming: true, idempotency: true, externalNetwork: false, writes: false },
          queryModes: ['latest', 'coverage', 'execution', 'node'],
          agents: snapshot.agents.map(agent => ({ id: agent.id, name: agent.name, runtime: agent.runtime })),
        })
      }
      if (method === 'POST' && url.pathname === '/api/v1/log-queries') {
        const requestId = requiredText(request.headers['idempotency-key'], 'Idempotency-Key')
        const payload = record(await body(request), 'log query request')
        closed(payload, ['agentId', 'query'], 'log query request')
        const snapshot = await options.service.snapshot()
        const agentId = payload.agentId === undefined
          ? snapshot.agents.find(agent => agent.enabled)?.id
          : requiredText(payload.agentId, 'agentId')
        if (agentId === undefined) throw new HttpError(409, 'no enabled Agent is available')
        const task = await options.service.submit({ agentId, query: parseLogQuery(payload.query), source: 'a2a', requestId })
        return json(response, 202, publicTask(task))
      }
      if (method === 'GET' && url.pathname === '/api/v1/log-queries') {
        const limitText = url.searchParams.get('limit') ?? '50'
        const limit = Number(limitText)
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, 'limit must be an integer between 1 and 100')
        return json(response, 200, { items: await options.service.listTasks(limit, { source: 'a2a' }) })
      }
      const taskMatch = /^\/api\/v1\/log-queries\/([^/]+)$/.exec(url.pathname)
      if (method === 'GET' && taskMatch?.[1] !== undefined) {
        const task = await options.service.getTask(decodeURIComponent(taskMatch[1]))
        if (task === undefined || task.source !== 'a2a') throw new HttpError(404, 'log query not found')
        return json(response, 200, publicTask(task))
      }
      if (method === 'GET' && url.pathname === '/api/v1/events') {
        securityHeaders(response)
        response.statusCode = 200
        response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
        response.setHeader('Connection', 'keep-alive')
        const send = async (): Promise<void> => {
          response.write(`event: tasks\ndata: ${JSON.stringify(await options.service.listTasks(100, { source: 'a2a' }))}\n\n`)
        }
        await send()
        sseResponses.add(response)
        const timer = setInterval(() => { if (!response.writableEnded) void send() }, 2000)
        request.once('close', () => { clearInterval(timer); sseResponses.delete(response) })
        return
      }
      throw new HttpError(404, 'endpoint not found')
    } catch (error: unknown) {
      const status = error instanceof HttpError ? error.status : error instanceof TypeError ? 400 : 500
      const message = error instanceof Error ? error.message : String(error)
      json(response, status, { error: { message } })
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => { server.off('error', reject); resolve() })
  })
  const address = server.address() as AddressInfo
  const localOrigin = expectedOrigin(address.port)
  const publicOrigin = options.publicOrigin ?? [...allowedOrigins].find(origin => origin.startsWith('https://')) ?? localOrigin
  const snapshot = await options.service.snapshot()
  const bridge = createControllerA2AService(options.service)
  const app = express()
  app.disable('x-powered-by')
  app.use((_request, response, next) => { response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff'); next() })
  const adapters = snapshot.agents.filter(agent => agent.enabled).map(agent => {
    const basePath = `/a2a/${encodeURIComponent(agent.id)}`
    const adapter = createPlatformA2AAdapter({
      service: bridge,
      agent: {
        id: agent.id,
        name: agent.name,
        description: agent.description ?? agent.name,
        version: '1.0.0',
        skills: agent.skills.map((skill, index) => ({
          id: `${agent.id}-${index + 1}`,
          name: skill,
          description: skill,
          tags: [agent.taskKind],
          examples: [],
          inputModes: agent.inputModes,
          outputModes: agent.outputModes,
          securityRequirements: [{ schemes: { bearer: { list: [] } } }],
        })),
      },
      endpointUrl: `${publicOrigin}${basePath}`,
      bearerToken: options.a2aToken,
      principalId: 'tailnet-a2a-client',
    })
    app.use(`${basePath}/.well-known/agent-card.json`, adapter.agentCardHandler)
    app.use(`${basePath}/agent-card.json`, adapter.agentCardHandler)
    app.use(basePath, adapter.bearerMiddleware, adapter.jsonRpcHandler)
    return { agentId: agent.id, basePath, adapter }
  })
  if (adapters[0] !== undefined) app.use('/.well-known/agent-card.json', adapters[0].adapter.agentCardHandler)
  app.get('/a2a/agents', (_request, response) => response.json({
    protocolVersion: '1.0',
    note: 'Private registry; each linked document is an A2A Agent Card.',
    agents: adapters.map(item => ({ agentId: item.agentId, cardUrl: `${publicOrigin}${item.basePath}/agent-card.json` })),
  }))
  app.use((_request, response) => response.status(404).json({ error: 'A2A endpoint not found' }))
  a2aApp = app
  return {
    url: localOrigin,
    async close() {
      for (const response of sseResponses) response.end()
      await new Promise<void>((resolve, reject) => server.close(error => error === undefined ? resolve() : reject(error)))
    },
  }
}
