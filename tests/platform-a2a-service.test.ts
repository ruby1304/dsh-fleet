import { readFile, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Role, type Message } from '@a2a-js/sdk'
import { describe, expect, it } from 'vitest'
import { createControllerA2AService } from '../src/platform/a2a-service.ts'
import { createPlatformService } from '../src/platform/controller.ts'
import type { AgentRunResult, AgentRunner, BusinessAgentConfig, PlatformTask } from '../src/platform/types.ts'

class ImmediateRunner implements AgentRunner {
  async start(_agent: BusinessAgentConfig): Promise<void> {}
  async run(_agent: BusinessAgentConfig, _prompt: string, sessionId: string): Promise<AgentRunResult> {
    return { sessionId, finalResponse: 'fixture result', eventCount: 1, notificationCount: 1 }
  }
  async stop(_agentId: string): Promise<void> {}
  async close(): Promise<void> {}
}

async function fixture(): Promise<{ configPath: string; stateDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fleet-a2a-service-'))
  const stateDir = join(root, 'state')
  const benchmarkPath = join(root, 'benchmark.yml')
  await writeFile(benchmarkPath, `
schemaVersion: 1
agentId: log-reader
name: fixture benchmark
cases:
  - id: basic
    name: basic
    prompt: fixture
    assertions: []
`)
  const configPath = join(root, 'config.yml')
  await writeFile(configPath, `
schemaVersion: 1
stateDir: ${stateDir}
agents:
  - id: log-reader
    name: Log Reader
    enabled: true
    runner:
      kind: dsh-sdk
      command: /runtime/bin
      args: []
      cordisPath: ${join(root, 'cordis.yml')}
      cwd: ${root}
      sessionRoot: ${join(root, 'sessions')}
      provider: fixture
      model: fixture-model
      maxTokens: 1024
      requestTimeoutMs: 10000
      envAllowlist: []
      autostart: false
    permissions: { mode: read-only, externalNetwork: false }
    benchmarkPath: ${benchmarkPath}
`)
  return { configPath, stateDir }
}

function message(messageId: string, contextId = ''): Message {
  return {
    messageId,
    contextId,
    taskId: '',
    role: Role.ROLE_USER,
    parts: [{
      content: { $case: 'data', value: { environment: 'production', mode: 'latest', appId: '101', limit: 5 } },
      metadata: undefined,
      filename: '',
      mediaType: 'application/json',
    }],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  }
}

const payload = { environment: 'production', mode: 'latest', appId: '101', limit: 5 }

async function eventually<T>(read: () => T | Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let index = 0; index < 100; index++) {
    const value = await read()
    if (done(value)) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('condition not reached')
}

describe('Controller A2A service bridge', () => {
  it('persists the A2A context, message, request, and principal mapping', async () => {
    const { configPath, stateDir } = await fixture()
    const platform = createPlatformService(configPath, new ImmediateRunner())
    try {
      const originalMessage = message('message-persisted', 'context-persisted')
      const bridge = createControllerA2AService(platform)
      const submitted = await bridge.submit({
        agentId: 'log-reader',
        principalId: 'owner-a',
        messageId: originalMessage.messageId,
        contextId: originalMessage.contextId,
        payload,
        message: originalMessage,
      })

      expect(submitted).toMatchObject({
        agentId: 'log-reader',
        principalId: 'owner-a',
        contextId: 'context-persisted',
        revision: 1,
        status: 'submitted',
        history: [originalMessage],
      })
      const stored = JSON.parse(await readFile(
        join(stateDir, 'agents', 'log-reader', 'tasks', `${submitted.id}.json`),
        'utf8',
      )) as PlatformTask
      expect(stored).toMatchObject({
        id: submitted.id,
        source: 'a2a',
        requestId: 'message-persisted',
        principalId: 'owner-a',
        a2aContextId: 'context-persisted',
        a2aMessage: {
          messageId: 'message-persisted',
          contextId: 'context-persisted',
          role: Role.ROLE_USER,
          parts: [{ content: { $case: 'data', value: payload } }],
        },
        statusHistory: [{ status: 'queued' }],
      })
      expect(await bridge.get(submitted.id, 'log-reader', 'owner-a')).toMatchObject({ id: submitted.id })
      expect(await bridge.get(submitted.id, 'log-reader', 'owner-b')).toBeUndefined()
    } finally {
      await platform.close()
    }
  })

  it('lists only the owner scope with an opaque cursor and preserves cancel semantics', async () => {
    const { configPath } = await fixture()
    const platform = createPlatformService(configPath, new ImmediateRunner())
    try {
      const bridge = createControllerA2AService(platform)
      const first = await bridge.submit({
        agentId: 'log-reader', principalId: 'owner-a', messageId: 'owner-a-1', contextId: 'context-a',
        payload, message: message('owner-a-1', 'context-a'),
      })
      const second = await bridge.submit({
        agentId: 'log-reader', principalId: 'owner-a', messageId: 'owner-a-2', contextId: 'context-a',
        payload, message: message('owner-a-2', 'context-a'),
      })
      await bridge.submit({
        agentId: 'log-reader', principalId: 'owner-b', messageId: 'owner-b-1', contextId: 'context-b',
        payload, message: message('owner-b-1', 'context-b'),
      })

      const pageOne = await bridge.list({ agentId: 'log-reader', principalId: 'owner-a', pageSize: 1 })
      expect(pageOne.totalSize).toBe(2)
      expect(pageOne.tasks).toHaveLength(1)
      expect(pageOne.nextCursor).toBeDefined()
      expect(pageOne.nextCursor).not.toBe('1')
      const cursor = pageOne.nextCursor
      if (cursor === undefined) throw new Error('expected a second page')
      const pageTwo = await bridge.list({
        agentId: 'log-reader', principalId: 'owner-a', pageSize: 1, cursor,
      })
      expect(pageTwo.totalSize).toBe(2)
      expect(new Set([...pageOne.tasks, ...pageTwo.tasks].map(task => task.id))).toEqual(new Set([first.id, second.id]))
      expect(await bridge.list({ agentId: 'log-reader', principalId: 'owner-b', pageSize: 10 }))
        .toMatchObject({ totalSize: 1, tasks: [{ principalId: 'owner-b' }] })

      expect(await bridge.cancel(first.id, 'log-reader', 'owner-b')).toEqual({ kind: 'not-found' })
      expect(await bridge.cancel(first.id, 'log-reader', 'owner-a')).toMatchObject({
        kind: 'canceled', task: { id: first.id, status: 'canceled', principalId: 'owner-a' },
      })
      expect(await bridge.cancel(first.id, 'log-reader', 'owner-a')).toMatchObject({
        kind: 'not-cancelable', task: { id: first.id, status: 'canceled' },
      })
    } finally {
      await platform.close()
    }
  })

  it('replays submitted, working, and completed after a fast task already finished', async () => {
    const { configPath } = await fixture()
    const platform = createPlatformService(configPath, new ImmediateRunner())
    try {
      await platform.startAgent('log-reader')
      const bridge = createControllerA2AService(platform)
      const submitted = await bridge.submit({
        agentId: 'log-reader', principalId: 'owner-fast', messageId: 'message-fast', contextId: 'context-fast',
        payload, message: message('message-fast', 'context-fast'),
      })
      await eventually(() => platform.getTask(submitted.id), task => task?.status === 'succeeded')

      const replay = []
      for await (const event of bridge.stream(submitted.id, 'log-reader', 'owner-fast', 0)) replay.push(event)
      expect(replay.map(event => event.revision)).toEqual([1, 2, 3])
      expect(replay.map(event => event.task.status)).toEqual(['submitted', 'working', 'completed'])
      expect(replay.map(event => event.task.contextId)).toEqual(['context-fast', 'context-fast', 'context-fast'])
      expect(replay.map(event => event.task.history[0]?.messageId)).toEqual(['message-fast', 'message-fast', 'message-fast'])
      expect(replay[2]?.task.result).toBe('fixture result')
    } finally {
      await platform.close()
    }
  })
})
