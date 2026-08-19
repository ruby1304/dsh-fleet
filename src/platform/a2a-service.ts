import { randomUUID } from 'node:crypto'
import type { Message } from '@a2a-js/sdk'
import type { SubmitTaskInput } from './controller.ts'
import type {
  PlatformA2ACancelResult,
  PlatformA2AListInput,
  PlatformA2AListResult,
  PlatformA2AService,
  PlatformA2ASubmitInput,
  PlatformA2ATask,
  PlatformA2ATaskEvent,
  PlatformA2ATaskState,
} from './a2a.ts'
import type { PlatformTask, PlatformTaskStatus } from './types.ts'

interface ControllerA2ABridgeService {
  submit(input: SubmitTaskInput): Promise<PlatformTask>
  getTask(id: string): PlatformTask | undefined | Promise<PlatformTask | undefined>
  listTasks(limit?: number, filters?: { agentId?: string; source?: PlatformTask['source']; principalId?: string }): PlatformTask[] | Promise<PlatformTask[]>
  cancelTask(id: string, actor?: string): Promise<PlatformTask>
}

const terminal = new Set<PlatformA2ATaskState>(['completed', 'failed', 'canceled', 'rejected'])

function state(status: PlatformTaskStatus): PlatformA2ATaskState {
  if (status === 'queued') return 'submitted'
  if (status === 'running') return 'working'
  if (status === 'succeeded') return 'completed'
  if (status === 'canceled') return 'canceled'
  if (status === 'rejected') return 'rejected'
  return 'failed'
}

function revision(status: PlatformTaskStatus): number {
  if (status === 'queued') return 1
  if (status === 'running') return 2
  return 3
}

function toA2ATask(task: PlatformTask, historical?: { status: PlatformTaskStatus; at: string; revision: number }): PlatformA2ATask {
  const selectedStatus = historical?.status ?? task.status
  const selectedState = state(selectedStatus)
  return {
    id: task.id,
    agentId: task.agentId,
    principalId: task.principalId ?? task.source,
    contextId: task.a2aContextId ?? task.id,
    revision: historical?.revision ?? (task.statusHistory?.length ?? revision(task.status)),
    status: selectedState,
    createdAt: task.createdAt,
    updatedAt: historical?.at ?? task.updatedAt,
    history: task.a2aMessage === undefined ? [] : [task.a2aMessage as Message],
    ...(selectedState === 'completed' && task.finalResponse !== undefined ? { result: task.finalResponse } : {}),
    ...((selectedState === 'failed' || selectedState === 'canceled' || selectedState === 'rejected') && task.error !== undefined ? { error: { code: selectedState === 'canceled' ? 'task-canceled' : 'task-failed' } } : {}),
  }
}

function owned(task: PlatformTask | undefined, agentId: string, principalId: string): PlatformTask | undefined {
  return task?.source === 'a2a' && task.agentId === agentId && task.principalId === principalId ? task : undefined
}

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0
  const raw = Buffer.from(cursor, 'base64url').toString('utf8')
  if (!/^\d+$/.test(raw)) throw new TypeError('invalid page cursor')
  return Number(raw)
}

export function createControllerA2AService(service: ControllerA2ABridgeService): PlatformA2AService {
  return {
    async submit(input: PlatformA2ASubmitInput): Promise<PlatformA2ATask> {
      const task = await service.submit({
        agentId: input.agentId,
        principalId: input.principalId,
        requestId: input.messageId,
        source: 'a2a',
        data: input.payload,
        contextId: input.contextId ?? randomUUID(),
        message: input.message,
      })
      return toA2ATask(task)
    },

    async get(taskId: string, agentId: string, principalId: string): Promise<PlatformA2ATask | undefined> {
      const task = owned(await service.getTask(taskId), agentId, principalId)
      return task === undefined ? undefined : toA2ATask(task)
    },

    async list(input: PlatformA2AListInput): Promise<PlatformA2AListResult> {
      const all = (await service.listTasks(Number.MAX_SAFE_INTEGER, { agentId: input.agentId, source: 'a2a', principalId: input.principalId }))
        .map(task => toA2ATask(task))
        .filter(task => input.contextId === undefined || task.contextId === input.contextId)
        .filter(task => input.status === undefined || task.status === input.status)
        .filter(task => input.statusUpdatedAfter === undefined || task.updatedAt > input.statusUpdatedAfter)
      const offset = decodeCursor(input.cursor)
      const tasks = all.slice(offset, offset + input.pageSize)
      const next = offset + tasks.length
      return { tasks, totalSize: all.length, ...(next >= all.length ? {} : { nextCursor: Buffer.from(String(next)).toString('base64url') }) }
    },

    async cancel(taskId: string, agentId: string, principalId: string): Promise<PlatformA2ACancelResult> {
      const current = owned(await service.getTask(taskId), agentId, principalId)
      if (current === undefined) return { kind: 'not-found' }
      if (current.status !== 'queued' && current.status !== 'running') return { kind: 'not-cancelable', task: toA2ATask(current) }
      try {
        return { kind: 'canceled', task: toA2ATask(await service.cancelTask(taskId, 'a2a')) }
      } catch {
        const latest = owned(await service.getTask(taskId), agentId, principalId)
        return latest === undefined ? { kind: 'not-found' } : { kind: 'not-cancelable', task: toA2ATask(latest) }
      }
    },

    async *stream(taskId: string, agentId: string, principalId: string, afterRevision: number): AsyncIterable<PlatformA2ATaskEvent> {
      let seen = afterRevision
      while (true) {
        const current = owned(await service.getTask(taskId), agentId, principalId)
        if (current === undefined) return
        const history = current.statusHistory ?? [{ status: current.status, at: current.updatedAt }]
        for (let index = seen; index < history.length; index++) {
          const entry = history[index]
          if (entry === undefined) continue
          const eventRevision = index + 1
          const task = toA2ATask(current, { ...entry, revision: eventRevision })
          seen = eventRevision
          yield { revision: eventRevision, task }
        }
        const task = toA2ATask(current)
        if (terminal.has(task.status)) return
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    },
  }
}
