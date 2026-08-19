import { describe, expect, it } from 'vitest'
import { DshAgentRunner, type HarnessFactory } from '../src/platform/runtime.ts'
import type { BusinessAgentConfig } from '../src/platform/types.ts'

const agent: BusinessAgentConfig = {
  id: 'log-reader',
  name: '日志查询',
      enabled: true,
      executionMode: 'agent',
  taskKind: 'log-query',
  skills: ['log-query'],
  inputModes: ['application/json'],
  outputModes: ['text/plain'],
  runner: {
    kind: 'dsh-sdk',
    command: '/runtime/bin',
    args: ['--config'],
    cordisPath: '/runtime/cordis.yml',
    cwd: '/tmp',
    sessionRoot: '/tmp/dsh-fleet-runtime-test',
    provider: 'provider-a',
    model: 'model-a',
    maxTokens: 1024,
    requestTimeoutMs: 10_000,
    envAllowlist: ['TEST_AGENT_SECRET'],
    autostart: false,
  },
  permissions: { mode: 'read-only', externalNetwork: false },
  benchmarkPath: '/tmp/benchmark.yml',
}

describe('DSH agent runner', () => {
  it('reuses one harness and only forwards allowlisted environment variables', async () => {
    const previousSecret = process.env.TEST_AGENT_SECRET
    const previousOther = process.env.TEST_AGENT_OTHER
    process.env.TEST_AGENT_SECRET = 'allowed'
    process.env.TEST_AGENT_OTHER = 'blocked'
    const options: unknown[] = []
    let starts = 0
    let closes = 0
    const factory: HarnessFactory = value => {
      options.push(value)
      return {
        async start() { starts++ },
        async run(_input, runOptions) { return { sessionId: runOptions.sessionId, finalResponse: 'ok', events: [{}], notifications: [{}, {}] } },
        async close() { closes++ },
      }
    }
    try {
      const runner = new DshAgentRunner(factory)
      await runner.start(agent)
      const first = await runner.run(agent, 'one', 'session-1')
      const second = await runner.run(agent, 'two', 'session-2')
      await runner.close()
      expect(options).toHaveLength(1)
      expect(starts).toBe(1)
      expect(closes).toBe(1)
      expect(first).toMatchObject({ finalResponse: 'ok', eventCount: 1, notificationCount: 2 })
      expect(second.sessionId).toBe('session-2')
      const launch = options[0] as { launch: { args: string[]; env: Record<string, string> } }
      expect(launch.launch.args).toEqual(['--config', '/runtime/cordis.yml'])
      expect(launch.launch.env.TEST_AGENT_SECRET).toBe('allowed')
      expect(launch.launch.env.TEST_AGENT_OTHER).toBeUndefined()
      expect(launch.launch.env.DSH_SESSION_ROOT).toBe('/tmp/dsh-fleet-runtime-test')
      expect(launch.launch.env.DSH_CWD).toBe('/tmp')
    } finally {
      if (previousSecret === undefined) delete process.env.TEST_AGENT_SECRET
      else process.env.TEST_AGENT_SECRET = previousSecret
      if (previousOther === undefined) delete process.env.TEST_AGENT_OTHER
      else process.env.TEST_AGENT_OTHER = previousOther
    }
  })
})
