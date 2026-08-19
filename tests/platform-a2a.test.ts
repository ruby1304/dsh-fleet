import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  Role,
  TaskState,
  type Message,
  type Part,
  type SendMessageRequest,
  type SendMessageResult,
  type StreamResponse,
  type Task,
} from '@a2a-js/sdk'
import { ClientFactory, JsonRpcTransportFactory, type Client } from '@a2a-js/sdk/client'
import { RequestMalformedError } from '@a2a-js/sdk/errors'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createPlatformA2AAdapter,
  type PlatformA2AAdapter,
  type PlatformA2ACancelResult,
  type PlatformA2AListInput,
  type PlatformA2AListResult,
  type PlatformA2AService,
  type PlatformA2ASubmitInput,
  type PlatformA2ATask,
  type PlatformA2ATaskEvent,
} from '../src/platform/a2a.ts'

const TOKEN = 'fixture-opaque-token-value'
const PRINCIPAL = 'fixture-owner'
const AGENT_ID = 'fixture-agent'

function cloneTask(task: PlatformA2ATask): PlatformA2ATask {
  return structuredClone(task)
}

function settled(task: PlatformA2ATask): boolean {
  return ['completed', 'failed', 'canceled', 'rejected', 'input-required', 'auth-required'].includes(task.status)
}

class TestA2AService implements PlatformA2AService {
  readonly submissions: PlatformA2ASubmitInput[] = []
  private readonly tasks = new Map<string, PlatformA2ATask>()
  private readonly events = new Map<string, PlatformA2ATaskEvent[]>()
  private readonly waiters = new Map<string, Array<() => void>>()
  private sequence = 0

  async submit(input: PlatformA2ASubmitInput): Promise<PlatformA2ATask> {
    this.submissions.push(structuredClone(input))
    const id = input.taskId ?? `task-${++this.sequence}`
    const timestamp = new Date(Date.now() + this.sequence).toISOString()
    const task: PlatformA2ATask = {
      id,
      agentId: input.agentId,
      principalId: input.principalId,
      contextId: input.contextId ?? `context-${this.sequence}`,
      revision: 0,
      status: 'submitted',
      createdAt: timestamp,
      updatedAt: timestamp,
      history: [input.message],
    }
    this.tasks.set(id, task)
    this.events.set(id, [])
    const payload = typeof input.payload === 'object' && input.payload !== null
      ? input.payload as Record<string, unknown>
      : {}
    queueMicrotask(() => {
      this.transition(id, { status: 'working' })
      if (payload.mode === 'hold') return
      queueMicrotask(() => {
        if (payload.mode === 'fail') this.transition(id, { status: 'failed', error: { code: 'fixture-failure' } })
        else this.transition(id, { status: 'completed', result: { received: input.payload } })
      })
    })
    return cloneTask(task)
  }

  async get(taskId: string, agentId: string, principalId: string): Promise<PlatformA2ATask | undefined> {
    const task = this.tasks.get(taskId)
    if (task?.agentId !== agentId || task.principalId !== principalId) return undefined
    return cloneTask(task)
  }

  async list(input: PlatformA2AListInput): Promise<PlatformA2AListResult> {
    let tasks = [...this.tasks.values()]
      .filter(task => task.agentId === input.agentId && task.principalId === input.principalId)
      .filter(task => input.contextId === undefined || task.contextId === input.contextId)
      .filter(task => input.status === undefined || task.status === input.status)
      .filter(task => input.statusUpdatedAfter === undefined || task.updatedAt >= input.statusUpdatedAfter)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    const totalSize = tasks.length
    const offset = input.cursor === undefined ? 0 : Number(input.cursor)
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RequestMalformedError('invalid fixture cursor')
    tasks = tasks.slice(offset, offset + input.pageSize)
    const nextOffset = offset + tasks.length
    return {
      tasks: tasks.map(cloneTask),
      ...(nextOffset >= totalSize ? {} : { nextCursor: String(nextOffset) }),
      totalSize,
    }
  }

  async cancel(taskId: string, agentId: string, principalId: string): Promise<PlatformA2ACancelResult> {
    const task = this.tasks.get(taskId)
    if (task?.agentId !== agentId || task.principalId !== principalId) return { kind: 'not-found' }
    if (settled(task)) return { kind: 'not-cancelable', task: cloneTask(task) }
    return { kind: 'canceled', task: this.transition(taskId, { status: 'canceled' }) }
  }

  async *stream(
    taskId: string,
    agentId: string,
    principalId: string,
    afterRevision: number,
  ): AsyncIterable<PlatformA2ATaskEvent> {
    let revision = afterRevision
    while (true) {
      const task = this.tasks.get(taskId)
      if (task?.agentId !== agentId || task.principalId !== principalId) return
      const next = this.events.get(taskId)?.find(event => event.revision > revision)
      if (next !== undefined) {
        revision = next.revision
        yield structuredClone(next)
        continue
      }
      if (settled(task)) return
      await new Promise<void>(resolve => {
        const waiters = this.waiters.get(taskId) ?? []
        waiters.push(resolve)
        this.waiters.set(taskId, waiters)
      })
    }
  }

  finish(taskId: string, result: unknown): PlatformA2ATask {
    return this.transition(taskId, { status: 'completed', result })
  }

  private transition(
    taskId: string,
    update: Pick<PlatformA2ATask, 'status'> & Partial<Pick<PlatformA2ATask, 'result' | 'error'>>,
  ): PlatformA2ATask {
    const current = this.tasks.get(taskId)
    if (current === undefined) throw new Error('fixture task not found')
    const next: PlatformA2ATask = {
      ...current,
      ...update,
      revision: current.revision + 1,
      updatedAt: new Date(Date.parse(current.updatedAt) + 1).toISOString(),
    }
    this.tasks.set(taskId, next)
    this.events.get(taskId)?.push({ revision: next.revision, task: cloneTask(next) })
    for (const resolve of this.waiters.get(taskId) ?? []) resolve()
    this.waiters.delete(taskId)
    return cloneTask(next)
  }
}

function part(content: Part['content'], mediaType = ''): Part {
  return { content, metadata: undefined, filename: '', mediaType }
}

function message(parts: Part[], overrides: Partial<Message> = {}): Message {
  return {
    messageId: 'message-1',
    contextId: '',
    taskId: '',
    role: Role.ROLE_USER,
    parts,
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
    ...overrides,
  }
}

function sendRequest(value: Message, returnImmediately = false): SendMessageRequest {
  return {
    tenant: '',
    message: value,
    configuration: {
      acceptedOutputModes: ['application/json'],
      taskPushNotificationConfig: undefined,
      returnImmediately,
    },
    metadata: undefined,
  }
}

function dataValue(response: StreamResponse): unknown {
  if (response.payload?.$case !== 'artifactUpdate') return undefined
  return response.payload.value.artifact?.parts[0]?.content?.value
}

async function rejectionCode(operation: Promise<unknown>): Promise<number | undefined> {
  try {
    await operation
    throw new Error('operation unexpectedly succeeded')
  } catch (error: unknown) {
    return (error as { envelopeCode?: number }).envelopeCode
  }
}

function taskResult(result: SendMessageResult): Task {
  if (!('id' in result)) throw new Error('fixture expected a Task response')
  return result
}

describe('official A2A SDK platform adapter', () => {
  let server: Server
  let url: string
  let service: TestA2AService
  let adapter: PlatformA2AAdapter
  let client: Client

  beforeEach(async () => {
    const app = express()
    server = await new Promise<Server>((resolve, reject) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
      listening.once('error', reject)
    })
    const address = server.address() as AddressInfo
    url = `http://127.0.0.1:${address.port}`
    service = new TestA2AService()
    adapter = createPlatformA2AAdapter({
      service,
      agent: { id: AGENT_ID, name: 'Fixture Agent', description: 'Runs fixture tasks' },
      endpointUrl: `${url}/a2a/v1`,
      bearerToken: TOKEN,
      principalId: PRINCIPAL,
    })
    app.use('/.well-known/agent-card.json', adapter.agentCardHandler)
    app.use('/a2a/v1', adapter.bearerMiddleware, adapter.jsonRpcHandler)
    const authenticatedFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set('Authorization', `Bearer ${TOKEN}`)
      return await fetch(input, { ...init, headers })
    }
    client = await new ClientFactory({
      transports: [new JsonRpcTransportFactory({ fetchImpl: authenticatedFetch })],
    }).createFromUrl(url)
  })

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error === undefined ? resolve() : reject(error)))
  })

  it('publishes a v1 JSON-RPC card and authenticates before dispatch', async () => {
    const card = await client.getAgentCard()
    expect(card).toMatchObject({
      name: 'Fixture Agent',
      supportedInterfaces: [{
        url: `${url}/a2a/v1`, protocolBinding: 'JSONRPC', protocolVersion: '1.0', tenant: AGENT_ID,
      }],
      capabilities: { streaming: true, pushNotifications: false, extendedAgentCard: false },
      defaultInputModes: ['application/json'],
      defaultOutputModes: ['application/json'],
    })
    expect(card.securitySchemes.bearer?.scheme).toMatchObject({
      $case: 'httpAuthSecurityScheme', value: { scheme: 'Bearer', bearerFormat: 'opaque' },
    })

    const unauthorized = await fetch(`${url}/a2a/v1`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.headers.get('www-authenticate')).toBe('Bearer')

    await client.sendMessage(sendRequest(message([part({ $case: 'data', value: { ok: true } }, 'application/json')]), true))
    expect(service.submissions[0]?.principalId).toBe(PRINCIPAL)
    expect(JSON.stringify(service.submissions[0])).not.toContain(TOKEN)
  })

  it('prioritizes DataPart and accepts only JSON text fallback', async () => {
    await client.sendMessage(sendRequest(message([
      part({ $case: 'text', value: 'not-json' }, 'text/plain'),
      part({ $case: 'data', value: { source: 'data' } }, 'application/json'),
    ]), true))
    expect(service.submissions.at(-1)?.payload).toEqual({ source: 'data' })

    await client.sendMessage(sendRequest(message([
      part({ $case: 'text', value: '{"source":"text"}' }, 'text/plain'),
    ], { messageId: 'message-2' }), true))
    expect(service.submissions.at(-1)?.payload).toEqual({ source: 'text' })

    expect(await rejectionCode(client.sendMessage(sendRequest(message([
      part({ $case: 'text', value: 'not-json' }, 'text/plain'),
    ], { messageId: 'message-3' }))))).toBe(-32602)
    expect(await rejectionCode(client.sendMessage(sendRequest(message([
      part({ $case: 'raw', value: Buffer.from('x') }, 'application/octet-stream'),
    ], { messageId: 'message-4' }))))).toBe(-32005)
    expect(await rejectionCode(client.sendMessage(sendRequest(message([
      part({ $case: 'data', value: {} }, 'application/json'),
    ], { messageId: '', role: Role.ROLE_AGENT }))))).toBe(-32602)
  })

  it('returns blocking results and streams ordered replay through terminal close', async () => {
    const blocking = taskResult(await client.sendMessage(sendRequest(message([
      part({ $case: 'data', value: { mode: 'blocking' } }, 'application/json'),
    ]))))
    expect(blocking.status?.state).toBe(TaskState.TASK_STATE_COMPLETED)
    expect(blocking.artifacts[0]?.parts[0]?.content?.value).toEqual({ received: { mode: 'blocking' } })

    const streamed: StreamResponse[] = []
    for await (const event of client.sendMessageStream(sendRequest(message([
      part({ $case: 'data', value: { mode: 'stream' } }, 'application/json'),
    ], { messageId: 'message-stream' })))) streamed.push(event)
    expect(streamed.map(event => event.payload?.$case)).toEqual([
      'task', 'statusUpdate', 'artifactUpdate', 'statusUpdate',
    ])
    expect(streamed[1]?.payload?.$case === 'statusUpdate' && streamed[1].payload.value.status?.state)
      .toBe(TaskState.TASK_STATE_WORKING)
    expect(dataValue(streamed[2] as StreamResponse)).toEqual({ received: { mode: 'stream' } })
    expect(streamed[3]?.payload?.$case === 'statusUpdate' && streamed[3].payload.value.status?.state)
      .toBe(TaskState.TASK_STATE_COMPLETED)

    const failed = taskResult(await client.sendMessage(sendRequest(message([
      part({ $case: 'data', value: { mode: 'fail' } }, 'application/json'),
    ], { messageId: 'message-fail' }))))
    expect(failed.status).toMatchObject({
      state: TaskState.TASK_STATE_FAILED,
      message: { role: Role.ROLE_AGENT },
    })
  })

  it('supports owned get, cursor list, cancellation, and resubscription', async () => {
    const first = taskResult(await client.sendMessage(sendRequest(message([
      part({ $case: 'data', value: { mode: 'hold' } }, 'application/json'),
    ], { messageId: 'message-hold-1' }), true)))
    const second = taskResult(await client.sendMessage(sendRequest(message([
      part({ $case: 'data', value: { mode: 'hold' } }, 'application/json'),
    ], { messageId: 'message-hold-2' }), true)))
    const fetched = await client.getTask({ tenant: '', id: first.id, historyLength: 1 })
    expect(fetched.id).toBe(first.id)
    expect(fetched.history).toHaveLength(1)

    const pageOne = await client.listTasks({
      tenant: '', contextId: '', status: TaskState.TASK_STATE_UNSPECIFIED, pageSize: 1, pageToken: '',
      historyLength: 0, statusTimestampAfter: undefined, includeArtifacts: false,
    })
    expect(pageOne).toMatchObject({ pageSize: 1, totalSize: 2 })
    expect(pageOne.nextPageToken).not.toBe('')
    const pageTwo = await client.listTasks({
      tenant: '', contextId: '', status: TaskState.TASK_STATE_UNSPECIFIED, pageSize: 1,
      pageToken: pageOne.nextPageToken, historyLength: 0, statusTimestampAfter: undefined, includeArtifacts: false,
    })
    expect(pageTwo.tasks[0]?.id).toBe(second.id)
    expect(await rejectionCode(client.listTasks({
      tenant: '', contextId: '', status: TaskState.TASK_STATE_UNSPECIFIED, pageSize: 1, pageToken: 'bad',
      historyLength: 0, statusTimestampAfter: undefined, includeArtifacts: false,
    }))).toBe(-32602)
    expect(await rejectionCode(client.listTasks({
      tenant: '', contextId: '', status: TaskState.TASK_STATE_UNSPECIFIED, pageSize: 1, pageToken: '',
      historyLength: 0, statusTimestampAfter: 'not-a-timestamp', includeArtifacts: false,
    }))).toBe(-32602)

    const canceled = await client.cancelTask({ tenant: '', id: first.id, metadata: undefined })
    expect(canceled.status?.state).toBe(TaskState.TASK_STATE_CANCELED)
    expect(await rejectionCode(client.cancelTask({ tenant: '', id: first.id, metadata: undefined }))).toBe(-32002)
    expect(await rejectionCode(client.getTask({ tenant: '', id: 'missing', historyLength: 0 }))).toBe(-32001)

    const subscription = client.resubscribeTask({ tenant: '', id: second.id })
    const current = await subscription.next()
    expect(current.value?.payload?.$case).toBe('task')
    service.finish(second.id, { resubscribed: true })
    const remaining: StreamResponse[] = []
    for await (const event of subscription) remaining.push(event)
    expect(remaining.map(event => event.payload?.$case)).toEqual(['artifactUpdate', 'statusUpdate'])
    expect(await rejectionCode(client.resubscribeTask({ tenant: '', id: second.id }).next())).toBe(-32004)
  })

  it('returns the standard errors for push, extended card, and malformed input', async () => {
    const pushRequest = sendRequest(message([
      part({ $case: 'data', value: { mode: 'hold' } }, 'application/json'),
    ]))
    if (pushRequest.configuration === undefined) throw new Error('fixture configuration missing')
    pushRequest.configuration.taskPushNotificationConfig = {
      tenant: '', id: '', taskId: '', url: 'https://example.test/push', token: 'x', authentication: undefined,
    }
    expect(await rejectionCode(client.sendMessage(pushRequest))).toBe(-32003)

    const rpc = async (method: string, params: unknown): Promise<{ error?: { code: number } }> => {
      const response = await fetch(`${url}/a2a/v1`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          'A2A-Version': '1.0',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: method, method, params }),
      })
      return await response.json() as { error?: { code: number } }
    }
    expect((await rpc('GetExtendedAgentCard', { tenant: AGENT_ID })).error?.code).toBe(-32004)
    expect((await rpc('CreateTaskPushNotificationConfig', {
      tenant: AGENT_ID, id: '', taskId: 'missing', url: 'https://example.test/push', token: '',
    })).error?.code).toBe(-32003)
    expect((await rpc('SendMessage', { tenant: AGENT_ID, message: { messageId: 'empty', role: 'ROLE_USER', parts: [] } })).error?.code)
      .toBe(-32602)
  })
})
