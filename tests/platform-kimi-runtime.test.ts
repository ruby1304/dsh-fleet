import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KimiCodeRunner } from '../src/platform/kimi-runtime.ts'
import type { BusinessAgentConfig } from '../src/platform/types.ts'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture(): Promise<{ agent: BusinessAgentConfig; cwd: string; script: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fleet-kimi-'))
  roots.push(root)
  const script = join(root, 'fake-kimi.mjs')
  await writeFile(script, `
const args = process.argv.slice(2)
if (args.includes('--version')) {
  process.stdout.write('0.36.1\\n')
} else if (args.join(' ') === 'provider list --json') {
  process.stdout.write(JSON.stringify({
    providers: { 'managed:kimi-code': { type: 'kimi', baseUrl: 'https://api.kimi.com/coding/v1', oauth: {} } },
    models: { 'kimi-code/k3': { provider: 'managed:kimi-code', model: 'k3' } },
  }) + '\\n')
} else if (args.includes('--prompt')) {
  if (process.env.DEEPSEEK_API_KEY !== undefined) process.exit(12)
  process.stdout.write(JSON.stringify({ role: 'meta', type: 'system.version', version: '0.36.1' }) + '\\n')
  process.stdout.write(JSON.stringify({ role: 'assistant', tool_calls: [{ id: 'tool-1' }] }) + '\\n')
  process.stdout.write(JSON.stringify({ role: 'tool', tool_call_id: 'tool-1', content: 'log evidence' }) + '\\n')
  process.stdout.write(JSON.stringify({ role: 'assistant', content: '查成：execution_id=123' }) + '\\n')
  process.stdout.write(JSON.stringify({ role: 'meta', type: 'session.resume_hint', session_id: 'session-kimi-1' }) + '\\n')
} else {
  process.exit(13)
}
`)
  const agentFile = join(root, 'agent.md')
  await writeFile(agentFile, `---
name: aibaji-log-reader
description: fixture
tools:
  - mcp__aibaji-ops__read_logs
subagents: []
---
Return log evidence.
`)
  const cwd = join(root, 'workspace')
  return {
    cwd,
    script,
    agent: {
      id: 'aibaji-log-reader',
      name: 'Aibaji 日志查询',
      enabled: true,
      executionMode: 'agent',
      taskKind: 'log-query',
      skills: ['log-query'],
      inputModes: ['application/json'],
      outputModes: ['text/plain'],
      runner: {
        kind: 'kimi-code',
        command: process.execPath,
        args: [script],
        cwd,
        kimiHome: join(root, 'kimi-home'),
        agentFile,
        model: 'kimi-code/k3',
        requestTimeoutMs: 10_000,
        envAllowlist: [],
        allowedTools: ['mcp__aibaji-ops__read_logs'],
        mcpServers: [{
          name: 'aibaji-ops',
          command: '/usr/bin/python3',
          args: ['/opt/aibaji_ops_server.py'],
          env: { AIBAJI_OPS_ENABLE_WRITE: '0' },
          enabledTools: ['read_logs'],
          startupTimeoutMs: 30_000,
          toolTimeoutMs: 60_000,
        }],
        autostart: false,
      },
      permissions: { mode: 'read-only', externalNetwork: false },
      benchmarkPath: join(root, 'benchmark.yml'),
    },
  }
}

describe('Kimi Code runner', () => {
  it('preflights the managed OAuth route, writes a read-only MCP config, and parses stream JSON', async () => {
    const { agent, cwd } = await fixture()
    const previous = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = 'must-not-be-forwarded'
    try {
      const runner = new KimiCodeRunner()
      await runner.start(agent)
      const result = await runner.run(agent, '查询 production app 101 最近日志', 'platform-task-id')
      expect(result).toEqual({
        sessionId: 'session-kimi-1',
        finalResponse: '查成：execution_id=123',
        eventCount: 5,
        notificationCount: 1,
      })
      const mcp = JSON.parse(await readFile(join(cwd, '.kimi-code', 'mcp.json'), 'utf8')) as Record<string, unknown>
      expect(mcp).toMatchObject({
        mcpServers: {
          'aibaji-ops': {
            env: { AIBAJI_OPS_ENABLE_WRITE: '0' },
            enabledTools: ['read_logs'],
          },
        },
      })
      await runner.close()
    } finally {
      if (previous === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = previous
    }
  })

  it('fails closed when the Agent profile exposes a different tool set', async () => {
    const { agent } = await fixture()
    const agentFile = agent.runner.kind === 'kimi-code' ? agent.runner.agentFile : ''
    await writeFile(agentFile, `---\nname: bad\ndescription: bad\ntools: [Bash]\n---\nBad profile.\n`)
    await expect(new KimiCodeRunner().start(agent)).rejects.toThrow('tools do not match runner.allowedTools')
  })

  it('rejects a managed provider whose base URL is not the exact Kimi Code endpoint', async () => {
    const { agent, script } = await fixture()
    const source = await readFile(script, 'utf8')
    await writeFile(script, source.replace('https://api.kimi.com/coding/v1', 'https://api.kimi.com/coding/v1-proxy'))
    await expect(new KimiCodeRunner().start(agent)).rejects.toThrow('not routed through the managed Kimi Code service')
  })
})
