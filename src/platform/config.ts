import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { AgentDeliveryConfig, AgentPlatformConfig, AgentRunnerConfig, BusinessAgentConfig, BusinessTaskKind, KimiMcpServerConfig } from './types.ts'

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(field + ' must be an object')
  return value as Record<string, unknown>
}

function closed(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const allowed = new Set(keys)
  const unknown = Object.keys(value).filter(key => !allowed.has(key))
  if (unknown.length > 0) throw new TypeError(field + ' has unsupported fields: ' + unknown.join(', '))
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value !== value.trim()) {
    throw new TypeError(field + ' must be a trimmed non-empty string')
  }
  return value
}

function absolute(value: unknown, field: string, baseDir: string): string {
  const path = text(value, field)
  return isAbsolute(path) ? path : resolve(baseDir, path)
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(field + ' must be a boolean')
  return value
}

function boundedInteger(value: unknown, field: string, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new TypeError(`${field} must be an integer between ${minimum} and ${maximum}`)
  }
  return value as number
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || item.trim().length === 0 || item !== item.trim())) {
    throw new TypeError(field + ' must be an array of trimmed non-empty strings')
  }
  return [...new Set(value as string[])]
}

function stringRecord(value: unknown, field: string): Record<string, string> {
  const raw = record(value, field)
  const result: Record<string, string> = {}
  for (const [key, item] of Object.entries(raw)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new TypeError(field + ' contains an invalid environment name')
    if (typeof item !== 'string') throw new TypeError(field + '.' + key + ' must be a string')
    if (/(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/.test(key)) {
      throw new TypeError(field + ' must not contain literal credentials; use a dedicated credential store')
    }
    result[key] = item
  }
  return result
}

function parseKimiMcpServers(value: unknown, field: string, baseDir: string): KimiMcpServerConfig[] {
  if (!Array.isArray(value) || value.length === 0) throw new TypeError(field + ' must be a non-empty array')
  const servers = value.map((item, index) => {
    const itemField = `${field}[${index}]`
    const raw = record(item, itemField)
    closed(raw, ['name', 'command', 'args', 'env', 'enabledTools', 'startupTimeoutMs', 'toolTimeoutMs'], itemField)
    const name = text(raw.name, itemField + '.name')
    if (!/^[a-z][a-z0-9-]{1,62}$/.test(name)) throw new TypeError(itemField + '.name must use lowercase letters, digits, and hyphens')
    const enabledTools = stringArray(raw.enabledTools, itemField + '.enabledTools')
    if (enabledTools.length === 0 || enabledTools.some(tool => !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(tool))) {
      throw new TypeError(itemField + '.enabledTools must contain explicit tool names')
    }
    return {
      name,
      command: absolute(raw.command, itemField + '.command', baseDir),
      args: stringArray(raw.args ?? [], itemField + '.args'),
      env: stringRecord(raw.env ?? {}, itemField + '.env'),
      enabledTools,
      startupTimeoutMs: boundedInteger(raw.startupTimeoutMs ?? 30_000, itemField + '.startupTimeoutMs', 1, 2_147_483_647),
      toolTimeoutMs: boundedInteger(raw.toolTimeoutMs ?? 60_000, itemField + '.toolTimeoutMs', 1, 2_147_483_647),
    }
  })
  if (new Set(servers.map(server => server.name)).size !== servers.length) throw new TypeError(field + ' names must be unique')
  return servers
}

function parseRunner(value: unknown, field: string, baseDir: string): AgentRunnerConfig {
  const raw = record(value, field)
  if (raw.kind !== 'dsh-sdk' && raw.kind !== 'kimi-code') throw new TypeError(field + '.kind must equal dsh-sdk or kimi-code')
  const allowlist = stringArray(raw.envAllowlist ?? [], field + '.envAllowlist')
  for (const name of allowlist) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new TypeError(field + '.envAllowlist contains an invalid environment name')
  }
  if (raw.kind === 'kimi-code') {
    closed(raw, ['kind', 'command', 'args', 'cwd', 'kimiHome', 'agentFile', 'model', 'requestTimeoutMs', 'envAllowlist', 'allowedTools', 'mcpServers', 'autostart'], field)
    const model = text(raw.model, field + '.model')
    if (!model.startsWith('kimi-code/')) throw new TypeError(field + '.model must use a kimi-code managed model alias')
    const forbiddenEnvironment = /^(?:DEEPSEEK_|KIMI_API_KEY$|KIMI_BASE_URL$|KIMI_WEB_(?:SEARCH|FETCH)_(?:API_KEY|BASE_URL)$|OPENAI_|ANTHROPIC_|GOOGLE_)/
    if (allowlist.some(name => forbiddenEnvironment.test(name))) {
      throw new TypeError(field + '.envAllowlist must not override the Kimi managed model or web routes')
    }
    const allowedTools = stringArray(raw.allowedTools, field + '.allowedTools')
    if (allowedTools.length === 0 || allowedTools.some(tool => !/^mcp__[a-z][a-z0-9-]{1,62}__[a-zA-Z][a-zA-Z0-9_-]*$/.test(tool))) {
      throw new TypeError(field + '.allowedTools must contain explicit MCP tools; external network tools are disabled')
    }
    const mcpServers = parseKimiMcpServers(raw.mcpServers, field + '.mcpServers', baseDir)
    const exposedMcpTools = new Set(mcpServers.flatMap(server => server.enabledTools.map(tool => `mcp__${server.name}__${tool}`)))
    if (allowedTools.some(tool => tool.startsWith('mcp__') && !exposedMcpTools.has(tool))) {
      throw new TypeError(field + '.allowedTools references a tool not exposed by mcpServers')
    }
    return {
      kind: 'kimi-code',
      command: absolute(raw.command, field + '.command', baseDir),
      args: stringArray(raw.args ?? [], field + '.args'),
      cwd: absolute(raw.cwd, field + '.cwd', baseDir),
      kimiHome: absolute(raw.kimiHome, field + '.kimiHome', baseDir),
      agentFile: absolute(raw.agentFile, field + '.agentFile', baseDir),
      model,
      requestTimeoutMs: boundedInteger(raw.requestTimeoutMs, field + '.requestTimeoutMs', 1000, 3_600_000),
      envAllowlist: allowlist,
      allowedTools,
      mcpServers,
      autostart: raw.autostart === undefined ? false : boolean(raw.autostart, field + '.autostart'),
    }
  }
  closed(raw, ['kind', 'command', 'args', 'cordisPath', 'cwd', 'sessionRoot', 'provider', 'model', 'maxTokens', 'requestTimeoutMs', 'envAllowlist', 'autostart'], field)
  return {
    kind: 'dsh-sdk',
    command: absolute(raw.command, field + '.command', baseDir),
    args: stringArray(raw.args ?? [], field + '.args'),
    cordisPath: absolute(raw.cordisPath, field + '.cordisPath', baseDir),
    cwd: absolute(raw.cwd, field + '.cwd', baseDir),
    sessionRoot: absolute(raw.sessionRoot, field + '.sessionRoot', baseDir),
    provider: text(raw.provider, field + '.provider'),
    model: text(raw.model, field + '.model'),
    maxTokens: boundedInteger(raw.maxTokens, field + '.maxTokens', 256, 131_072),
    requestTimeoutMs: boundedInteger(raw.requestTimeoutMs, field + '.requestTimeoutMs', 1000, 3_600_000),
    envAllowlist: allowlist,
    autostart: raw.autostart === undefined ? false : boolean(raw.autostart, field + '.autostart'),
  }
}

function parseAgent(value: unknown, index: number, baseDir: string): BusinessAgentConfig {
  const field = `agents[${index}]`
  const raw = record(value, field)
  closed(raw, ['id', 'name', 'description', 'enabled', 'taskKind', 'skills', 'inputModes', 'outputModes', 'runner', 'permissions', 'benchmarkPath', 'executionMode', 'delivery'], field)
  const id = text(raw.id, field + '.id')
  if (!/^[a-z][a-z0-9-]{1,62}$/.test(id)) throw new TypeError(field + '.id must use lowercase letters, digits, and hyphens')
  const permissions = record(raw.permissions, field + '.permissions')
  closed(permissions, ['mode', 'externalNetwork'], field + '.permissions')
  if (permissions.mode !== 'read-only') throw new TypeError(field + '.permissions.mode must equal read-only in V1')
  if (permissions.externalNetwork !== false) throw new TypeError(field + '.permissions.externalNetwork must equal false in V1')
  const description = raw.description === undefined ? undefined : text(raw.description, field + '.description')
  const taskKind = (raw.taskKind ?? 'log-query') as BusinessTaskKind
  if (!['log-query', 'incident-triage', 'cost-audit', 'quality-review'].includes(taskKind)) throw new TypeError(field + '.taskKind is unsupported')
  const skills = stringArray(raw.skills ?? [taskKind], field + '.skills')
  if (skills.length === 0) throw new TypeError(field + '.skills must not be empty')
  const inputModes = stringArray(raw.inputModes ?? ['application/json'], field + '.inputModes')
  const outputModes = stringArray(raw.outputModes ?? ['text/plain'], field + '.outputModes')
  if (inputModes.some(mode => mode !== 'application/json' && mode !== 'text/plain')) throw new TypeError(field + '.inputModes is unsupported')
  if (outputModes.some(mode => mode !== 'application/json' && mode !== 'text/plain')) throw new TypeError(field + '.outputModes is unsupported')
  const delivery = raw.delivery === undefined ? undefined : (() => {
    const deliveryRaw = record(raw.delivery, field + '.delivery')
    closed(deliveryRaw, ['sourcePath', 'toolImplementations', 'requirements', 'design', 'evaluation'], field + '.delivery')
    const parseArtifact = (value: unknown, name: string): AgentDeliveryConfig['requirements'] => {
      const artifactRaw = record(value, `${field}.delivery.${name}`)
      closed(artifactRaw, ['version', 'path'], `${field}.delivery.${name}`)
      return {
        version: text(artifactRaw.version, `${field}.delivery.${name}.version`),
        path: absolute(artifactRaw.path, `${field}.delivery.${name}.path`, baseDir),
      }
    }
    if (!Array.isArray(deliveryRaw.toolImplementations) || deliveryRaw.toolImplementations.length === 0) {
      throw new TypeError(field + '.delivery.toolImplementations must be a non-empty array')
    }
    const toolImplementations = deliveryRaw.toolImplementations.map((value, index) => {
      const implementationRaw = record(value, `${field}.delivery.toolImplementations[${index}]`)
      closed(implementationRaw, ['name', 'path'], `${field}.delivery.toolImplementations[${index}]`)
      return {
        name: text(implementationRaw.name, `${field}.delivery.toolImplementations[${index}].name`),
        path: absolute(implementationRaw.path, `${field}.delivery.toolImplementations[${index}].path`, baseDir),
      }
    })
    if (new Set(toolImplementations.map(item => item.name)).size !== toolImplementations.length) {
      throw new TypeError(field + '.delivery.toolImplementations names must be unique')
    }
    return {
      sourcePath: absolute(deliveryRaw.sourcePath, field + '.delivery.sourcePath', baseDir),
      toolImplementations,
      requirements: parseArtifact(deliveryRaw.requirements, 'requirements'),
      design: parseArtifact(deliveryRaw.design, 'design'),
      evaluation: parseArtifact(deliveryRaw.evaluation, 'evaluation'),
    }
  })()
  return {
    id,
    name: text(raw.name, field + '.name'),
    ...(description === undefined ? {} : { description }),
    enabled: raw.enabled === undefined ? true : boolean(raw.enabled, field + '.enabled'),
    taskKind,
    skills,
    inputModes: inputModes as BusinessAgentConfig['inputModes'],
    outputModes: outputModes as BusinessAgentConfig['outputModes'],
    runner: parseRunner(raw.runner, field + '.runner', baseDir),
    permissions: { mode: 'read-only', externalNetwork: false },
    benchmarkPath: absolute(raw.benchmarkPath, field + '.benchmarkPath', baseDir),
    executionMode: raw.executionMode === undefined ? 'agent' : (() => {
      if (raw.executionMode !== 'agent' && raw.executionMode !== 'hybrid' && raw.executionMode !== 'deterministic') throw new TypeError(field + '.executionMode is unsupported')
      return raw.executionMode
    })(),
    ...(delivery === undefined ? {} : { delivery }),
  }
}

export function parseAgentPlatformConfig(source: string, configPath = resolve('agent-platform.yml')): AgentPlatformConfig {
  const raw = record(parseYaml(source) as unknown, 'agent platform config')
  closed(raw, ['schemaVersion', 'stateDir', 'agents'], 'agent platform config')
  if (raw.schemaVersion !== 1) throw new TypeError('schemaVersion must equal 1')
  if (!Array.isArray(raw.agents) || raw.agents.length === 0) throw new TypeError('agents must be a non-empty array')
  const baseDir = dirname(resolve(configPath))
  const agents = raw.agents.map((agent, index) => parseAgent(agent, index, baseDir))
  if (new Set(agents.map(agent => agent.id)).size !== agents.length) throw new TypeError('agent ids must be unique')
  const workspaces = agents.map(agent => agent.runner.cwd)
  if (new Set(workspaces).size !== workspaces.length) throw new TypeError('agent runner workspaces must be unique')
  const sessionRoots = agents.filter(agent => agent.runner.kind === 'dsh-sdk').map(agent => agent.runner.kind === 'dsh-sdk' ? agent.runner.sessionRoot : '')
  if (new Set(sessionRoots).size !== sessionRoots.length) throw new TypeError('dsh-sdk session roots must be unique')
  return {
    schemaVersion: 1,
    stateDir: absolute(raw.stateDir, 'stateDir', baseDir),
    agents,
  }
}

export async function loadAgentPlatformConfig(path: string): Promise<AgentPlatformConfig> {
  return parseAgentPlatformConfig(await readFile(path, 'utf8'), path)
}

export function agentConfigHash(agent: BusinessAgentConfig): string {
  return createHash('sha256').update(JSON.stringify(agent)).digest('hex')
}
