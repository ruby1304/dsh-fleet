import { createHash, timingSafeEqual } from 'node:crypto'
import {
  AgentCard,
  Role,
  TaskState,
  type AgentProvider,
  type AgentSkill,
  type Artifact,
  type CancelTaskRequest,
  type DeleteTaskPushNotificationConfigRequest,
  type GetExtendedAgentCardRequest,
  type GetTaskPushNotificationConfigRequest,
  type GetTaskRequest,
  type ListTaskPushNotificationConfigsRequest,
  type ListTaskPushNotificationConfigsResponse,
  type ListTasksRequest,
  type ListTasksResponse,
  type Message,
  type Part,
  type SendMessageRequest,
  type StreamResponse,
  type SubscribeToTaskRequest,
  type Task,
  type TaskPushNotificationConfig,
  type TaskStatus,
} from '@a2a-js/sdk'
import {
  ContentTypeNotSupportedError,
  PushNotificationNotSupportedError,
  RequestMalformedError,
  TaskNotCancelableError,
  TaskNotFoundError,
  UnsupportedOperationError,
  toJsonRpcError,
} from '@a2a-js/sdk/errors'
import type { A2ARequestHandler, ServerCallContext, User } from '@a2a-js/sdk/server'
import {
  agentCardHandler as createAgentCardHandler,
  jsonRpcHandler as createJsonRpcHandler,
} from '@a2a-js/sdk/server/express'
import type { Request, RequestHandler } from 'express'

const JSON_MEDIA_TYPE = 'application/json'
const TERMINAL_STATES = new Set<PlatformA2ATaskState>(['completed', 'failed', 'canceled', 'rejected'])
const SETTLED_STATES = new Set<PlatformA2ATaskState>([
  ...TERMINAL_STATES,
  'input-required',
  'auth-required',
])

export type PlatformA2ATaskState =
  | 'submitted'
  | 'working'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'rejected'
  | 'input-required'
  | 'auth-required'

export interface PlatformA2ATask {
  id: string
  agentId: string
  principalId: string
  contextId: string
  revision: number
  status: PlatformA2ATaskState
  createdAt: string
  updatedAt: string
  history: Message[]
  result?: unknown
  error?: unknown
}

export interface PlatformA2ASubmitInput {
  agentId: string
  principalId: string
  messageId: string
  contextId?: string
  taskId?: string
  payload: unknown
  message: Message
}

export interface PlatformA2AListInput {
  agentId: string
  principalId: string
  contextId?: string
  status?: PlatformA2ATaskState
  statusUpdatedAfter?: string
  pageSize: number
  cursor?: string
}

export interface PlatformA2AListResult {
  tasks: PlatformA2ATask[]
  nextCursor?: string
  totalSize: number
}

export type PlatformA2ACancelResult =
  | { kind: 'canceled'; task: PlatformA2ATask }
  | { kind: 'not-found' }
  | { kind: 'not-cancelable'; task?: PlatformA2ATask }

export interface PlatformA2ATaskEvent {
  revision: number
  task: PlatformA2ATask
}

/**
 * The Controller-facing boundary required by the protocol adapter. Event streams
 * must replay every event after `afterRevision`, including events committed just
 * before the stream is opened.
 */
export interface PlatformA2AService {
  submit(input: PlatformA2ASubmitInput): Promise<PlatformA2ATask>
  get(taskId: string, agentId: string, principalId: string): Promise<PlatformA2ATask | undefined>
  list(input: PlatformA2AListInput): Promise<PlatformA2AListResult>
  cancel(taskId: string, agentId: string, principalId: string): Promise<PlatformA2ACancelResult>
  stream(taskId: string, agentId: string, principalId: string, afterRevision: number): AsyncIterable<PlatformA2ATaskEvent>
}

export interface PlatformA2AAgent {
  id: string
  name: string
  description: string
  version?: string
  skills?: AgentSkill[]
  provider?: AgentProvider
}

export interface PlatformA2AAdapterOptions {
  service: PlatformA2AService
  agent: PlatformA2AAgent
  endpointUrl: string
  bearerToken: string
  principalId: string
  tenant?: string
}

export interface PlatformA2AAdapter {
  card: AgentCard
  requestHandler: A2ARequestHandler
  agentCardHandler: RequestHandler
  bearerMiddleware: RequestHandler
  jsonRpcHandler: RequestHandler
}

function requiredText(value: string, field: string): string {
  if (value.length === 0 || value.trim() !== value) throw new TypeError(`${field} must be a non-empty trimmed string`)
  return value
}

function validateOptions(options: PlatformA2AAdapterOptions): void {
  requiredText(options.agent.id, 'agent.id')
  requiredText(options.agent.name, 'agent.name')
  requiredText(options.agent.description, 'agent.description')
  requiredText(options.principalId, 'principalId')
  requiredText(options.bearerToken, 'bearerToken')
  const endpoint = new URL(options.endpointUrl)
  if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new TypeError('endpointUrl must be an absolute HTTP(S) URL')
  if (options.tenant !== undefined) requiredText(options.tenant, 'tenant')
}

function opaqueTokenEquals(actual: string, expected: string): boolean {
  const actualDigest = createHash('sha256').update(actual, 'utf8').digest()
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(actualDigest, expectedDigest)
}

function bearerToken(request: Request): string | undefined {
  const match = /^Bearer ([^\s]+)$/i.exec(request.header('authorization') ?? '')
  return match?.[1]
}

function semanticError(message: string): Error | undefined {
  if (message.startsWith('Task not found:')) return new TaskNotFoundError(message)
  if (message.startsWith('Task not cancelable:')) return new TaskNotCancelableError(message)
  if (message === 'Push Notification is not supported') return new PushNotificationNotSupportedError(message)
  if (message === 'Authenticated extended Agent Card is not supported' || message === 'Terminal tasks cannot be resubscribed') {
    return new UnsupportedOperationError(message)
  }
  if (message.startsWith('DataPart media type') || message.startsWith('TextPart media type') ||
      message.startsWith('Only DataPart') || message.startsWith('Agent output requires')) {
    return new ContentTypeNotSupportedError(message)
  }
  const malformedPrefixes = [
    'authenticated principal',
    'tenant does not match',
    'message.',
    'task id',
    'DataPart must',
    'TextPart must',
    'historyLength',
    'pageSize',
    'pageToken',
    'status is',
    'statusTimestampAfter',
  ]
  if (message === 'message is required' || malformedPrefixes.some(prefix => message.startsWith(prefix))) {
    return new RequestMalformedError(message)
  }
  return undefined
}

function repairJsonRpcError(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const envelope = value as { error?: { code?: unknown; message?: unknown } }
  if (envelope.error?.code !== -32603 || typeof envelope.error.message !== 'string') return value
  const error = semanticError(envelope.error.message)
  return error === undefined ? value : { ...envelope, error: toJsonRpcError(error) }
}

function repairSseError(value: string): string {
  const prefix = 'event: error\ndata: '
  if (!value.startsWith(prefix) || !value.endsWith('\n\n')) return value
  try {
    const envelope = JSON.parse(value.slice(prefix.length, -2)) as unknown
    return `${prefix}${JSON.stringify(repairJsonRpcError(envelope))}\n\n`
  } catch {
    return value
  }
}

function repairSdkErrorMapping(handler: RequestHandler): RequestHandler {
  // SDK 1.0.1 bundles a second A2AError constructor into server/express,
  // so errors imported from @a2a-js/sdk/errors otherwise become -32603.
  return (request, response, next) => {
    const json = response.json.bind(response)
    response.json = ((value: unknown) => json(repairJsonRpcError(value))) as typeof response.json
    const write = response.write.bind(response)
    response.write = ((chunk: unknown, ...args: unknown[]) => {
      const repaired = typeof chunk === 'string' ? repairSseError(chunk) : chunk
      return write(repaired, ...args as [])
    }) as typeof response.write
    handler(request, response, next)
  }
}

function isIsoTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value))
}

function stateToProtocol(state: PlatformA2ATaskState): TaskState {
  switch (state) {
    case 'submitted': return TaskState.TASK_STATE_SUBMITTED
    case 'working': return TaskState.TASK_STATE_WORKING
    case 'completed': return TaskState.TASK_STATE_COMPLETED
    case 'failed': return TaskState.TASK_STATE_FAILED
    case 'canceled': return TaskState.TASK_STATE_CANCELED
    case 'input-required': return TaskState.TASK_STATE_INPUT_REQUIRED
    case 'rejected': return TaskState.TASK_STATE_REJECTED
    case 'auth-required': return TaskState.TASK_STATE_AUTH_REQUIRED
  }
}

function stateFromProtocol(state: TaskState): PlatformA2ATaskState | undefined {
  switch (state) {
    case TaskState.TASK_STATE_UNSPECIFIED: return undefined
    case TaskState.TASK_STATE_SUBMITTED: return 'submitted'
    case TaskState.TASK_STATE_WORKING: return 'working'
    case TaskState.TASK_STATE_COMPLETED: return 'completed'
    case TaskState.TASK_STATE_FAILED: return 'failed'
    case TaskState.TASK_STATE_CANCELED: return 'canceled'
    case TaskState.TASK_STATE_INPUT_REQUIRED: return 'input-required'
    case TaskState.TASK_STATE_REJECTED: return 'rejected'
    case TaskState.TASK_STATE_AUTH_REQUIRED: return 'auth-required'
    case TaskState.UNRECOGNIZED: throw new RequestMalformedError('status is not recognized')
  }
}

function dataPart(value: unknown): Part {
  return {
    content: { $case: 'data', value: value ?? null },
    metadata: undefined,
    filename: '',
    mediaType: JSON_MEDIA_TYPE,
  }
}

function artifact(task: PlatformA2ATask): Artifact {
  return {
    artifactId: `${task.id}:result`,
    name: 'result',
    description: 'Structured Agent result',
    parts: [dataPart(task.result)],
    metadata: { revision: task.revision },
    extensions: [],
  }
}

function statusMessage(task: PlatformA2ATask): Message | undefined {
  if (task.status !== 'failed') return undefined
  return {
    messageId: `${task.id}:status:${task.revision}`,
    contextId: task.contextId,
    taskId: task.id,
    role: Role.ROLE_AGENT,
    parts: [dataPart({ error: task.error ?? 'task execution failed' })],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  }
}

function taskStatus(task: PlatformA2ATask): TaskStatus {
  return {
    state: stateToProtocol(task.status),
    message: statusMessage(task),
    timestamp: task.updatedAt,
  }
}

function history(task: PlatformA2ATask, historyLength: number | undefined): Message[] {
  if (historyLength === undefined) return [...task.history]
  if (!Number.isInteger(historyLength) || historyLength < 0) throw new RequestMalformedError('historyLength must be a non-negative integer')
  if (historyLength === 0) return []
  return task.history.slice(-historyLength)
}

function protocolTask(
  task: PlatformA2ATask,
  historyLength?: number,
  includeArtifacts = true,
): Task {
  return {
    id: task.id,
    contextId: task.contextId,
    status: taskStatus(task),
    artifacts: includeArtifacts && task.status === 'completed' ? [artifact(task)] : [],
    history: history(task, historyLength),
    metadata: { agentId: task.agentId, revision: task.revision },
  }
}

function assertOwnedTask(
  task: PlatformA2ATask,
  agentId: string,
  principalId: string,
): PlatformA2ATask {
  if (task.agentId !== agentId || task.principalId !== principalId) {
    throw new Error('PlatformA2AService returned a task outside the requested ownership scope')
  }
  if (!Number.isInteger(task.revision) || task.revision < 0) throw new Error('PlatformA2AService returned an invalid task revision')
  return task
}

function principal(context: ServerCallContext): string {
  const user = context.user
  if (user?.isAuthenticated !== true || user.userName.length === 0) throw new RequestMalformedError('authenticated principal is required')
  return user.userName
}

function validateTenant(value: string, expected: string): void {
  if (value !== '' && value !== expected) throw new RequestMalformedError('tenant does not match this Agent')
}

function messagePayload(message: Message | undefined): { message: Message; payload: unknown } {
  if (message === undefined) throw new RequestMalformedError('message is required')
  if (message.messageId.length === 0) throw new RequestMalformedError('message.messageId is required')
  if (message.role !== Role.ROLE_USER) throw new RequestMalformedError('message.role must be ROLE_USER')
  if (message.taskId.length > 0 && message.contextId.length === 0) {
    throw new RequestMalformedError('message.contextId is required when message.taskId is set')
  }

  const structured = message.parts.find(part => part.content?.$case === 'data')
  if (structured !== undefined) {
    if (structured.mediaType !== '' && structured.mediaType !== JSON_MEDIA_TYPE) {
      throw new ContentTypeNotSupportedError(`DataPart media type must be ${JSON_MEDIA_TYPE}`)
    }
    if (structured.content?.$case !== 'data' || structured.content.value === undefined) {
      throw new RequestMalformedError('DataPart must contain a JSON value')
    }
    return { message, payload: structured.content.value }
  }

  const text = message.parts.find(part => part.content?.$case === 'text')
  if (text !== undefined) {
    if (text.mediaType !== '' && text.mediaType !== 'text/plain' && text.mediaType !== JSON_MEDIA_TYPE) {
      throw new ContentTypeNotSupportedError('TextPart media type is not supported')
    }
    try {
      return { message, payload: JSON.parse(text.content?.$case === 'text' ? text.content.value : '') as unknown }
    } catch (error: unknown) {
      throw new RequestMalformedError({ message: 'TextPart must contain valid JSON', cause: error })
    }
  }

  if (message.parts.length === 0) throw new RequestMalformedError('message.parts must contain JSON input')
  throw new ContentTypeNotSupportedError('Only DataPart and JSON TextPart inputs are supported')
}

function statusUpdate(task: PlatformA2ATask): StreamResponse {
  return {
    payload: {
      $case: 'statusUpdate',
      value: {
        taskId: task.id,
        contextId: task.contextId,
        status: taskStatus(task),
        metadata: { revision: task.revision },
      },
    },
  }
}

function artifactUpdate(task: PlatformA2ATask): StreamResponse {
  return {
    payload: {
      $case: 'artifactUpdate',
      value: {
        taskId: task.id,
        contextId: task.contextId,
        artifact: artifact(task),
        append: false,
        lastChunk: true,
        metadata: { revision: task.revision },
      },
    },
  }
}

async function* taskEvents(
  service: PlatformA2AService,
  initial: PlatformA2ATask,
  agentId: string,
  principalId: string,
): AsyncGenerator<StreamResponse, PlatformA2ATask, undefined> {
  let current = initial
  let emittedResultRevision = current.status === 'completed' ? current.revision : -1
  for await (const event of service.stream(current.id, agentId, principalId, current.revision)) {
    if (event.revision <= current.revision || event.task.revision !== event.revision) {
      throw new Error('PlatformA2AService emitted an out-of-order task event')
    }
    current = assertOwnedTask(event.task, agentId, principalId)
    if (current.id !== initial.id || current.contextId !== initial.contextId) {
      throw new Error('PlatformA2AService changed task identity during streaming')
    }
    if (current.status === 'completed' && current.revision > emittedResultRevision) {
      yield artifactUpdate(current)
      emittedResultRevision = current.revision
    }
    yield statusUpdate(current)
    if (SETTLED_STATES.has(current.status)) return current
  }
  return current
}

function defaultSkill(agent: PlatformA2AAgent): AgentSkill {
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    tags: [],
    examples: [],
    inputModes: [JSON_MEDIA_TYPE],
    outputModes: [JSON_MEDIA_TYPE],
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
  }
}

function cardSkills(agent: PlatformA2AAgent): AgentSkill[] {
  return (agent.skills ?? [defaultSkill(agent)]).map(skill => ({
    ...skill,
    inputModes: [JSON_MEDIA_TYPE],
    outputModes: [JSON_MEDIA_TYPE],
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
  }))
}

function buildCard(options: PlatformA2AAdapterOptions, tenant: string): AgentCard {
  return {
    name: options.agent.name,
    description: options.agent.description,
    supportedInterfaces: [{
      url: options.endpointUrl,
      protocolBinding: 'JSONRPC',
      tenant,
      protocolVersion: '1.0',
    }],
    provider: options.agent.provider,
    version: options.agent.version ?? '1.0.0',
    capabilities: {
      streaming: true,
      pushNotifications: false,
      extensions: [],
      extendedAgentCard: false,
    },
    securitySchemes: {
      bearer: {
        scheme: {
          $case: 'httpAuthSecurityScheme',
          value: {
            description: 'Opaque bearer token',
            scheme: 'Bearer',
            bearerFormat: 'opaque',
          },
        },
      },
    },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    defaultInputModes: [JSON_MEDIA_TYPE],
    defaultOutputModes: [JSON_MEDIA_TYPE],
    skills: cardSkills(options.agent),
    signatures: [],
  }
}

function createRequestHandler(
  options: PlatformA2AAdapterOptions,
  card: AgentCard,
  tenant: string,
): A2ARequestHandler {
  const { agent, service } = options

  const findTask = async (id: string, principalId: string): Promise<PlatformA2ATask> => {
    if (id.length === 0) throw new RequestMalformedError('task id is required')
    const task = await service.get(id, agent.id, principalId)
    if (task === undefined) throw new TaskNotFoundError(`Task not found: ${id}`)
    return assertOwnedTask(task, agent.id, principalId)
  }

  return {
    async getAgentCard() { return card },

    async getAuthenticatedExtendedAgentCard(_params: GetExtendedAgentCardRequest, _context: ServerCallContext) {
      throw new UnsupportedOperationError('Authenticated extended Agent Card is not supported')
    },

    async sendMessage(params: SendMessageRequest, context: ServerCallContext) {
      validateTenant(params.tenant, tenant)
      if (params.configuration?.taskPushNotificationConfig !== undefined) throw new PushNotificationNotSupportedError()
      if (params.configuration !== undefined && params.configuration.acceptedOutputModes.length > 0 &&
          !params.configuration.acceptedOutputModes.includes(JSON_MEDIA_TYPE)) {
        throw new ContentTypeNotSupportedError(`Agent output requires ${JSON_MEDIA_TYPE}`)
      }
      const parsed = messagePayload(params.message)
      const principalId = principal(context)
      let task = assertOwnedTask(await service.submit({
        agentId: agent.id,
        principalId,
        messageId: parsed.message.messageId,
        ...(parsed.message.contextId === '' ? {} : { contextId: parsed.message.contextId }),
        ...(parsed.message.taskId === '' ? {} : { taskId: parsed.message.taskId }),
        payload: parsed.payload,
        message: parsed.message,
      }), agent.id, principalId)
      if (params.configuration?.returnImmediately === true || SETTLED_STATES.has(task.status)) {
        return protocolTask(task, params.configuration?.historyLength)
      }
      const events = taskEvents(service, task, agent.id, principalId)
      while (true) {
        const next = await events.next()
        if (next.done) {
          task = next.value
          break
        }
      }
      if (!SETTLED_STATES.has(task.status)) throw new Error('PlatformA2AService stream ended before the task settled')
      return protocolTask(task, params.configuration?.historyLength)
    },

    async *sendMessageStream(params: SendMessageRequest, context: ServerCallContext) {
      validateTenant(params.tenant, tenant)
      if (params.configuration?.taskPushNotificationConfig !== undefined) throw new PushNotificationNotSupportedError()
      if (params.configuration !== undefined && params.configuration.acceptedOutputModes.length > 0 &&
          !params.configuration.acceptedOutputModes.includes(JSON_MEDIA_TYPE)) {
        throw new ContentTypeNotSupportedError(`Agent output requires ${JSON_MEDIA_TYPE}`)
      }
      const parsed = messagePayload(params.message)
      const principalId = principal(context)
      const task = assertOwnedTask(await service.submit({
        agentId: agent.id,
        principalId,
        messageId: parsed.message.messageId,
        ...(parsed.message.contextId === '' ? {} : { contextId: parsed.message.contextId }),
        ...(parsed.message.taskId === '' ? {} : { taskId: parsed.message.taskId }),
        payload: parsed.payload,
        message: parsed.message,
      }), agent.id, principalId)
      yield { payload: { $case: 'task', value: protocolTask(task, params.configuration?.historyLength) } }
      if (SETTLED_STATES.has(task.status)) return
      yield* taskEvents(service, task, agent.id, principalId)
    },

    async getTask(params: GetTaskRequest, context: ServerCallContext) {
      validateTenant(params.tenant, tenant)
      return protocolTask(await findTask(params.id, principal(context)), params.historyLength)
    },

    async listTasks(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
      validateTenant(params.tenant, tenant)
      const principalId = principal(context)
      if (params.pageSize !== undefined && (!Number.isInteger(params.pageSize) || params.pageSize < 1 || params.pageSize > 100)) {
        throw new RequestMalformedError('pageSize must be between 1 and 100')
      }
      if (params.statusTimestampAfter !== undefined && !isIsoTimestamp(params.statusTimestampAfter)) {
        throw new RequestMalformedError('statusTimestampAfter must be a valid ISO 8601 timestamp')
      }
      const pageSize = params.pageSize ?? 50
      let result: PlatformA2AListResult
      try {
        result = await service.list({
          agentId: agent.id,
          principalId,
          ...(params.contextId === '' ? {} : { contextId: params.contextId }),
          ...(stateFromProtocol(params.status) === undefined ? {} : { status: stateFromProtocol(params.status) as PlatformA2ATaskState }),
          ...(params.statusTimestampAfter === undefined ? {} : { statusUpdatedAfter: params.statusTimestampAfter }),
          pageSize,
          ...(params.pageToken === '' ? {} : { cursor: params.pageToken }),
        })
      } catch (error: unknown) {
        if (error instanceof RequestMalformedError) {
          throw new RequestMalformedError({ message: 'pageToken is invalid', cause: error })
        }
        throw error
      }
      const tasks = result.tasks.map(task => protocolTask(
        assertOwnedTask(task, agent.id, principalId),
        params.historyLength,
        params.includeArtifacts === true,
      ))
      return {
        tasks,
        nextPageToken: result.nextCursor ?? '',
        pageSize,
        totalSize: result.totalSize,
      }
    },

    async cancelTask(params: CancelTaskRequest, context: ServerCallContext) {
      validateTenant(params.tenant, tenant)
      if (params.id.length === 0) throw new RequestMalformedError('task id is required')
      const principalId = principal(context)
      const result = await service.cancel(params.id, agent.id, principalId)
      if (result.kind === 'not-found') throw new TaskNotFoundError(`Task not found: ${params.id}`)
      if (result.kind === 'not-cancelable') throw new TaskNotCancelableError(`Task not cancelable: ${params.id}`)
      return protocolTask(assertOwnedTask(result.task, agent.id, principalId))
    },

    async createTaskPushNotificationConfig(_params: TaskPushNotificationConfig, _context: ServerCallContext) {
      throw new PushNotificationNotSupportedError()
    },

    async getTaskPushNotificationConfig(_params: GetTaskPushNotificationConfigRequest, _context: ServerCallContext) {
      throw new PushNotificationNotSupportedError()
    },

    async listTaskPushNotificationConfigs(
      _params: ListTaskPushNotificationConfigsRequest,
      _context: ServerCallContext,
    ): Promise<ListTaskPushNotificationConfigsResponse> {
      throw new PushNotificationNotSupportedError()
    },

    async deleteTaskPushNotificationConfig(
      _params: DeleteTaskPushNotificationConfigRequest,
      _context: ServerCallContext,
    ) {
      throw new PushNotificationNotSupportedError()
    },

    async *resubscribe(params: SubscribeToTaskRequest, context: ServerCallContext) {
      validateTenant(params.tenant, tenant)
      const principalId = principal(context)
      const task = await findTask(params.id, principalId)
      if (TERMINAL_STATES.has(task.status)) throw new UnsupportedOperationError('Terminal tasks cannot be resubscribed')
      yield { payload: { $case: 'task', value: protocolTask(task) } }
      yield* taskEvents(service, task, agent.id, principalId)
    },
  }
}

export function createPlatformA2AAdapter(options: PlatformA2AAdapterOptions): PlatformA2AAdapter {
  validateOptions(options)
  const tenant = options.tenant ?? options.agent.id
  const card = buildCard(options, tenant)
  const requestHandler = createRequestHandler(options, card, tenant)
  const authenticatedUsers = new WeakMap<Request, User>()
  const user: User = {
    get isAuthenticated() { return true },
    get userName() { return options.principalId },
  }
  const bearerMiddleware: RequestHandler = (request, response, next) => {
    const token = bearerToken(request)
    if (token === undefined || !opaqueTokenEquals(token, options.bearerToken)) {
      response.setHeader('WWW-Authenticate', 'Bearer')
      response.status(401).json({ error: 'valid bearer token required' })
      return
    }
    authenticatedUsers.set(request, user)
    next()
  }
  const jsonRpcHandler = repairSdkErrorMapping(createJsonRpcHandler({
    requestHandler,
    userBuilder: async request => authenticatedUsers.get(request) ?? {
      get isAuthenticated() { return false },
      get userName() { return '' },
    },
  }))
  return {
    card,
    requestHandler,
    agentCardHandler: createAgentCardHandler({
      // SDK 1.0.1's Express card handler stringifies its provider result directly.
      agentCardProvider: async () => AgentCard.toJSON(card) as AgentCard,
      cache: { maxAge: 0 },
    }),
    bearerMiddleware,
    jsonRpcHandler,
  }
}
