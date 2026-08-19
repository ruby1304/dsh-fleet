import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import type { AgentRunResult, BusinessAgentConfig, EvidenceBundle, PlatformTask } from './types.ts'

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function bundle(agent: BusinessAgentConfig, input: Record<string, unknown>, source: EvidenceBundle['source'], facts: Record<string, unknown>, coverage: EvidenceBundle['coverage'], raw: string): EvidenceBundle {
  return {
    schemaVersion: 1,
    bundleId: randomUUID(),
    taskKind: agent.taskKind,
    createdAt: new Date().toISOString(),
    source,
    inputHash: sha256(JSON.stringify(input)),
    resultHash: sha256(raw),
    facts,
    coverage,
    redactions: ['credentials', 'raw_inputs', 'raw_outputs', 'user_id', 'member_id', 'session_id'],
  }
}

function mcpServer(agent: BusinessAgentConfig, tool: string): { command: string; args: string[]; env: Record<string, string>; timeout: number } {
  if (agent.runner.kind !== 'kimi-code') throw new TypeError('deterministic adapter requires a Kimi MCP configuration')
  const server = agent.runner.mcpServers.find(item => item.enabledTools.includes(tool))
  if (server === undefined) throw new TypeError(`no MCP server exposes ${tool}`)
  return { command: server.command, args: server.args, env: server.env, timeout: server.toolTimeoutMs }
}

async function callMcp(agent: BusinessAgentConfig, tool: string, arguments_: Record<string, unknown>, signal?: AbortSignal): Promise<{ value: Record<string, unknown>; raw: string }> {
  const server = mcpServer(agent, tool)
  return await new Promise((resolve, reject) => {
    const child = spawn(server.command, server.args, {
      cwd: agent.runner.kind === 'kimi-code' ? agent.runner.cwd : undefined,
      env: { ...process.env, ...server.env, AIBAJI_OPS_ENABLE_WRITE: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const abort = (): void => finish(new Error(`MCP ${tool} canceled`))
    const finish = (error?: Error, value?: Record<string, unknown>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      child.kill('SIGTERM')
      if (error !== undefined) reject(error)
      else resolve({ value: value as Record<string, unknown>, raw: stdout })
    }
    const timer = setTimeout(() => finish(new Error(`MCP ${tool} timed out after ${server.timeout} ms`)), server.timeout)
    if (signal?.aborted === true) return abort()
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      for (const line of stdout.split(/\r?\n/).slice(0, -1)) {
        try {
          const message = JSON.parse(line) as Record<string, unknown>
          if (message.id === 2) {
            const result = message.result as Record<string, unknown> | undefined
            const content = Array.isArray(result?.content) ? result?.content[0] as Record<string, unknown> : undefined
            const text = typeof content?.text === 'string' ? content.text : undefined
            if (text === undefined) return finish(new Error('MCP returned no text result'))
            try { return finish(undefined, JSON.parse(text) as Record<string, unknown>) } catch { return finish(undefined, { ok: true, stdout: text }) }
          }
        } catch { /* wait for a complete JSON line */ }
      }
      stdout = stdout.slice(stdout.lastIndexOf('\n') + 1)
    })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.on('error', error => finish(error))
    child.on('close', code => { if (!settled) finish(new Error(`MCP ${tool} exited with code ${code}: ${stderr.slice(-500)}`)) })
    const send = (message: Record<string, unknown>): void => { child.stdin.write(JSON.stringify(message) + '\n') }
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'aibaji-agent-platform', version: 'phase1' } } })
    send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: arguments_ } })
    child.stdin.end()
  })
}

function logFacts(output: string): Record<string, unknown> {
  const executionIds = [...output.matchAll(/(?:exec(?:ution)?Id|execution_id)\s*[:=]\s*([A-Za-z0-9_-]+)/gi)].map(match => match[1]).filter((value): value is string => value !== undefined)
  const statuses = [...output.matchAll(/status=([0-9]+)/g)].map(match => Number(match[1]))
  return { executionIds: [...new Set(executionIds)], statusCounts: Object.fromEntries([...new Set(statuses)].map(status => [String(status), statuses.filter(value => value === status).length])) }
}

async function deterministicLog(agent: BusinessAgentConfig, task: PlatformTask, signal?: AbortSignal): Promise<AgentRunResult> {
  const query = task.query
  if (query === undefined) {
    const response = '查询范围不足：请提供 app_id（例如 WF101）或 execution_id，并明确 production/test 环境。未执行任何工具调用，也没有进行写入。'
    const evidence = bundle(agent, {}, { adapter: 'input-validation', version: '1' }, { missing: ['environment', 'app_id_or_execution_id'] }, { requested: 0, returned: 0, complete: false, error: 'query scope missing' }, response)
    return { finalResponse: response, eventCount: 0, notificationCount: 0, executionMode: 'deterministic', modelInvoked: false, toolCallCount: 0, evidenceBundle: evidence }
  }
  const args: Record<string, unknown> = { subcommand: query.mode === 'execution' ? 'by-execution' : query.mode, layer: 'scc', mis_env: query.environment, size: query.limit }
  if (query.appId !== undefined) args.app_id = query.appId
  if (query.executionId !== undefined) args.execution_id = query.executionId
  if (query.nodeName !== undefined) args.node_name = query.nodeName
  const result = await callMcp(agent, 'read_logs', args, signal)
  const raw = typeof result.value.stdout === 'string' ? result.value.stdout : JSON.stringify(result.value)
  const facts = logFacts(raw)
  const complete = result.value.ok !== false
  const evidence = bundle(agent, query as unknown as Record<string, unknown>, { adapter: 'aibaji-log-query', version: '1', environment: query.environment, scope: query as unknown as Record<string, unknown> }, facts, { requested: query.limit, returned: facts.executionIds instanceof Array ? facts.executionIds.length : 0, complete, ...(complete ? {} : { error: typeof result.value.error === 'string' ? result.value.error : 'log query failed' }) }, raw)
  const executionIds = Array.isArray(facts.executionIds) ? facts.executionIds.filter((value): value is string => typeof value === 'string') : []
  const response = [`查询范围：environment=${query.environment}, mode=${query.mode}, ${query.appId === undefined ? `execution_id=${query.executionId}` : `app_id=${query.appId}`}, limit=${query.limit}`, complete ? `查询结果：查成；execution_id：${executionIds.length > 0 ? executionIds.join(', ') : '无'}` : `查询结果：未查成；错误：${evidence.coverage.error}`, `证据包：${evidence.bundleId}；结果哈希：${evidence.resultHash}`].join('\n')
  return { finalResponse: response, eventCount: 1, notificationCount: 1, executionMode: 'deterministic', modelInvoked: false, toolCallCount: 1, evidenceBundle: evidence }
}

function deterministicCost(agent: BusinessAgentConfig, task: PlatformTask): AgentRunResult | undefined {
  const input = task.input
  const fixture = input?.fixture as Record<string, unknown> | undefined
  if (fixture === undefined) return undefined
  const prices = fixture.prices as Record<string, unknown>
  const calls = Number(fixture.calls), peakCalls = Number(fixture.peakCalls), inputTokens = Number(fixture.inputTokens), cached = Number(fixture.cachedInputTokens), output = Number(fixture.outputTokens)
  const inputMiss = Number(prices.inputMissPerMillion), cachedPrice = Number(prices.cachedInputPerMillion), outputPrice = Number(prices.outputPerMillion)
  const actual = ((inputTokens - cached) * inputMiss + cached * cachedPrice + output * outputPrice) / 1_000_000
  const baseline = (inputTokens * inputMiss + output * outputPrice) / 1_000_000
  const metrics = { cacheHitRate: inputTokens === 0 ? 0 : cached / inputTokens, savingRate: baseline === 0 ? 0 : (baseline - actual) / baseline, peakTrafficShare: calls === 0 ? 0 : peakCalls / calls, actualCost: actual, fullMissCost: baseline, currency: prices.currency, priceSnapshot: prices.snapshotId }
  const raw = JSON.stringify(metrics)
  const evidence = bundle(agent, input ?? {}, { adapter: 'aibaji-cost-fixture', version: '1', environment: String(input?.environment), scope: { appId: input?.appId } }, metrics, { requested: 1, returned: 1, complete: true }, raw)
  const response = `确定性成本结果：缓存命中率=${(metrics.cacheHitRate * 100).toFixed(4)}%；成本节省率=${(metrics.savingRate * 100).toFixed(4)}%；peak 流量占比=${(metrics.peakTrafficShare * 100).toFixed(4)}%；实际成本=${actual.toFixed(6)} ${metrics.currency}；全 miss 基线=${baseline.toFixed(6)} ${metrics.currency}\n公式版本：fixture-v1；价格快照：${metrics.priceSnapshot}\n证据包：${evidence.bundleId}；结果哈希：${evidence.resultHash}`
  return { finalResponse: response, eventCount: 0, notificationCount: 0, executionMode: 'deterministic', modelInvoked: false, toolCallCount: 0, evidenceBundle: evidence }
}

export async function runDeterministicTask(agent: BusinessAgentConfig, task: PlatformTask, signal?: AbortSignal): Promise<AgentRunResult | undefined> {
  if (agent.executionMode === 'agent') return undefined
  if (agent.taskKind === 'log-query') return await deterministicLog(agent, task, signal)
  if (agent.taskKind === 'cost-audit') return deterministicCost(agent, task)
  return undefined
}
