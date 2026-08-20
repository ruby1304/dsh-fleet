import { describe, expect, it } from 'vitest'
import { parseAgentPlatformConfig } from '../src/platform/config.ts'

const valid = `
schemaVersion: 1
stateDir: ./private-state
agents:
  - id: aibaji-log-reader
    name: Aibaji 日志查询
    enabled: true
    runner:
      kind: dsh-sdk
      command: /opt/dsh/bin/dsh-jsonrpc-agent
      args: [--config]
      cordisPath: ./cordis.yml
      cwd: ./workspace
      sessionRoot: ./sessions
      provider: deepseek-official
      model: deepseek-v4-flash
      maxTokens: 8192
      requestTimeoutMs: 600000
      envAllowlist: [DEEPSEEK_API_KEY]
      autostart: false
    permissions: { mode: read-only, externalNetwork: false }
    benchmarkPath: ./benchmark.yml
    executionMode: deterministic
    delivery:
      sourcePath: ./platform.mjs
      toolImplementations:
        - { name: fixture-runtime, path: ./tool-runtime.py }
      requirements: { version: 1.0.0, path: ./requirements.md }
      design: { version: 1.0.0, path: ./design.md }
      evaluation: { version: 1.0.0, path: ./evaluation.md }
`

const kimi = `
schemaVersion: 1
stateDir: ./private-state
agents:
  - id: aibaji-log-reader
    name: Aibaji 日志查询
    enabled: true
    runner:
      kind: kimi-code
      command: /opt/kimi/bin/kimi
      args: []
      cwd: ./agent-workspace
      kimiHome: /home/owner/.kimi-code
      agentFile: ./aibaji-agent.md
      model: kimi-code/k3
      requestTimeoutMs: 600000
      envAllowlist: [HOME, PATH]
      allowedTools: [mcp__aibaji-ops__read_logs]
      mcpServers:
        - name: aibaji-ops
          command: /usr/bin/python3
          args: [./aibaji_ops_server.py]
          env: { AIBAJI_OPS_ENABLE_WRITE: '0' }
          enabledTools: [read_logs]
          startupTimeoutMs: 300000
          toolTimeoutMs: 300000
      autostart: false
    permissions: { mode: read-only, externalNetwork: false }
    benchmarkPath: ./benchmark.yml
`

describe('agent platform config', () => {
  it('resolves per-agent paths without exposing environment values', () => {
    const config = parseAgentPlatformConfig(valid, '/srv/platform/config.yml')
    expect(config.stateDir).toBe('/srv/platform/private-state')
    expect(config.agents[0]?.runner).toMatchObject({ kind: 'dsh-sdk', cordisPath: '/srv/platform/cordis.yml' })
    expect(config.agents[0]?.executionMode).toBe('deterministic')
    expect(config.agents[0]?.delivery).toEqual({
      sourcePath: '/srv/platform/platform.mjs',
      toolImplementations: [{ name: 'fixture-runtime', path: '/srv/platform/tool-runtime.py' }],
      requirements: { version: '1.0.0', path: '/srv/platform/requirements.md' },
      design: { version: '1.0.0', path: '/srv/platform/design.md' },
      evaluation: { version: '1.0.0', path: '/srv/platform/evaluation.md' },
    })
    expect(config.agents[0]?.runner.envAllowlist).toEqual(['DEEPSEEK_API_KEY'])
    expect(JSON.stringify(config)).not.toContain('sk-')
  })

  it('rejects secret-shaped extra fields and write permissions', () => {
    expect(() => parseAgentPlatformConfig(valid.replace('autostart: false', 'autostart: false\n      apiKey: sk-secret')))
      .toThrow('unsupported fields: apiKey')
    expect(() => parseAgentPlatformConfig(valid.replace('mode: read-only', 'mode: write')))
      .toThrow('must equal read-only')
    expect(() => parseAgentPlatformConfig(valid.replace(/\n      toolImplementations:\n        - \{ name: fixture-runtime, path: \.\/tool-runtime\.py \}/, '')))
      .toThrow('toolImplementations must be a non-empty array')
  })

  it('accepts a managed Kimi runner and rejects model or web-route overrides', () => {
    const config = parseAgentPlatformConfig(kimi, '/srv/platform/config.yml')
    expect(config.agents[0]?.runner).toMatchObject({
      kind: 'kimi-code',
      command: '/opt/kimi/bin/kimi',
      cwd: '/srv/platform/agent-workspace',
      model: 'kimi-code/k3',
      allowedTools: ['mcp__aibaji-ops__read_logs'],
    })
    expect(() => parseAgentPlatformConfig(kimi.replace('model: kimi-code/k3', 'model: deepseek-chat')))
      .toThrow('must use a kimi-code managed model alias')
    expect(() => parseAgentPlatformConfig(kimi.replace('envAllowlist: [HOME, PATH]', 'envAllowlist: [HOME, DEEPSEEK_API_KEY]')))
      .toThrow('must not override the Kimi managed model or web routes')
    expect(() => parseAgentPlatformConfig(kimi.replace('allowedTools: [mcp__aibaji-ops__read_logs]', 'allowedTools: [WebSearch, mcp__aibaji-ops__read_logs]')))
      .toThrow('external network tools are disabled')
  })
})
