import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { AgentRunResult, AgentRunner, BusinessAgentConfig, KimiCodeRunnerConfig } from './types.ts'

const MAX_STDOUT_BYTES = 4 * 1024 * 1024
const MAX_STDERR_BYTES = 1024 * 1024

interface KimiProviderListing {
  providers?: Record<string, { type?: unknown; baseUrl?: unknown; oauth?: unknown }>
  models?: Record<string, { provider?: unknown; model?: unknown }>
}

function kimiRunner(agent: BusinessAgentConfig): KimiCodeRunnerConfig {
  if (agent.runner.kind !== 'kimi-code') throw new TypeError(`agent ${agent.id} is not configured for kimi-code`)
  return agent.runner
}

function processEnvironment(runner: KimiCodeRunnerConfig): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    KIMI_CODE_HOME: runner.kimiHome,
    KIMI_CODE_LEGACY_FLAG: '1',
    KIMI_CODE_NO_AUTO_UPDATE: '1',
    KIMI_DISABLE_CRON: '1',
    KIMI_DISABLE_TELEMETRY: '1',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    NO_COLOR: '1',
  }
  for (const name of runner.envAllowlist) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

function boundedExec(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { ...options, encoding: 'utf8', maxBuffer: MAX_STDERR_BYTES }, (error, stdout) => {
      if (error !== null) {
        reject(new Error(`Kimi Code preflight failed (${args.at(-1) ?? 'command'}): ${error.message}`))
        return
      }
      resolve(stdout)
    })
  })
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(field + ' must be an object')
  return value as Record<string, unknown>
}

async function validateAgentProfile(path: string, expectedTools: string[]): Promise<void> {
  const source = await readFile(path, 'utf8')
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)
  if (match?.[1] === undefined) throw new TypeError('Kimi agent file must contain YAML frontmatter')
  const frontmatter = record(parseYaml(match[1]) as unknown, 'Kimi agent frontmatter')
  if (!Array.isArray(frontmatter.tools) || frontmatter.tools.some(tool => typeof tool !== 'string')) {
    throw new TypeError('Kimi agent file must contain an explicit tools array')
  }
  const actual = [...new Set(frontmatter.tools as string[])].sort()
  const expected = [...expectedTools].sort()
  if (actual.length !== expected.length || actual.some((tool, index) => tool !== expected[index])) {
    throw new TypeError('Kimi agent file tools do not match runner.allowedTools')
  }
}

async function writeMcpConfig(runner: KimiCodeRunnerConfig): Promise<void> {
  const path = join(runner.cwd, '.kimi-code', 'mcp.json')
  const value = {
    mcpServers: Object.fromEntries(runner.mcpServers.map(server => [server.name, {
      command: server.command,
      args: server.args,
      env: server.env,
      enabledTools: server.enabledTools,
      startupTimeoutMs: server.startupTimeoutMs,
      toolTimeoutMs: server.toolTimeoutMs,
    }])),
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + randomUUID() + '.tmp'
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, path)
}

function validateManagedRoute(source: string, model: string): void {
  let listing: KimiProviderListing
  try {
    listing = JSON.parse(source) as KimiProviderListing
  } catch {
    throw new Error('Kimi Code provider preflight returned invalid JSON')
  }
  const modelConfig = listing.models?.[model]
  const providerId = typeof modelConfig?.provider === 'string' ? modelConfig.provider : undefined
  const provider = providerId === undefined ? undefined : listing.providers?.[providerId]
  if (providerId !== 'managed:kimi-code' || provider?.type !== 'kimi' || provider.baseUrl !== 'https://api.kimi.com/coding/v1') {
    throw new Error(`Kimi Code model ${model} is not routed through the managed Kimi Code service`)
  }
  if (provider.oauth === undefined || provider.oauth === null) {
    throw new Error('Kimi Code managed provider has no OAuth configuration')
  }
}

function appendBounded(chunks: Buffer[], chunk: Buffer, limit: number, label: string): void {
  const size = chunks.reduce((total, item) => total + item.length, 0) + chunk.length
  if (size > limit) throw new Error(`Kimi Code ${label} exceeded the ${limit}-byte capture limit`)
  chunks.push(chunk)
}

function safeErrorDetail(stderr: string): string {
  const clean = stderr
    .replace(/(?:sk|Bearer)[-_A-Za-z0-9.]{12,}/gi, '[REDACTED]')
    .replace(/[\r\n]+/g, ' ')
    .trim()
  return clean.length === 0 ? '' : ': ' + clean.slice(-2000)
}

function terminate(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform !== 'win32' && child.pid !== undefined) {
    try {
      process.kill(-child.pid, 'SIGTERM')
      return
    } catch {}
  }
  child.kill('SIGTERM')
}

function kill(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform !== 'win32' && child.pid !== undefined) {
    try { process.kill(-child.pid, 'SIGKILL'); return } catch {}
  }
  child.kill('SIGKILL')
}

async function terminateAndWait(child: ChildProcessWithoutNullStreams, graceMs = 3_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>(resolve => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const done = (): void => { if (!settled) { settled = true; if (timer !== undefined) clearTimeout(timer); resolve() } }
    child.once('close', done)
    terminate(child)
    timer = setTimeout(() => { kill(child); setTimeout(done, 1_000) }, graceMs)
  })
}

export class KimiCodeRunner implements AgentRunner {
  private readonly ready = new Map<string, Promise<void>>()
  private readonly active = new Map<string, ChildProcessWithoutNullStreams>()

  async start(agent: BusinessAgentConfig): Promise<void> {
    const existing = this.ready.get(agent.id)
    if (existing !== undefined) return await existing
    const runner = kimiRunner(agent)
    const starting = (async () => {
      await mkdir(runner.cwd, { recursive: true, mode: 0o700 })
      await validateAgentProfile(runner.agentFile, runner.allowedTools)
      await writeMcpConfig(runner)
      const env = processEnvironment(runner)
      await boundedExec(runner.command, [...runner.args, '--version'], { cwd: runner.cwd, env, timeout: 10_000 })
      const listing = await boundedExec(runner.command, [...runner.args, 'provider', 'list', '--json'], { cwd: runner.cwd, env, timeout: 30_000 })
      validateManagedRoute(listing, runner.model)
    })()
    this.ready.set(agent.id, starting)
    try {
      await starting
    } catch (error) {
      this.ready.delete(agent.id)
      throw error
    }
  }

  async run(agent: BusinessAgentConfig, prompt: string, _sessionId: string, signal?: AbortSignal): Promise<AgentRunResult> {
    await this.start(agent)
    const runner = kimiRunner(agent)
    if (this.active.has(agent.id)) throw new Error(`Kimi Code agent ${agent.id} is already running`)
    const child = spawn(runner.command, [
      ...runner.args,
      '--prompt', prompt,
      '--output-format', 'stream-json',
      '--agent-file', runner.agentFile,
      '--model', runner.model,
    ], {
      cwd: runner.cwd,
      env: processEnvironment(runner),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    child.stdin.end()
    this.active.set(agent.id, child)
    const onAbort = (): void => { void terminateAndWait(child) }
    signal?.addEventListener('abort', onAbort, { once: true })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let captureError: Error | undefined
    child.stdout.on('data', (chunk: Buffer) => {
      try { appendBounded(stdout, chunk, MAX_STDOUT_BYTES, 'stdout') } catch (error) { captureError = error as Error; terminate(child) }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      try { appendBounded(stderr, chunk, MAX_STDERR_BYTES, 'stderr') } catch (error) { captureError = error as Error; terminate(child) }
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      void terminateAndWait(child)
    }, runner.requestTimeoutMs)
    const outcome = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve({ code, signal }))
    }).finally(() => {
      clearTimeout(timer)
      this.active.delete(agent.id)
      signal?.removeEventListener('abort', onAbort)
    })
    if (captureError !== undefined) throw captureError
    if (timedOut) throw new Error(`Kimi Code task timed out after ${runner.requestTimeoutMs} ms`)
    const stderrText = Buffer.concat(stderr).toString('utf8')
    if (outcome.code !== 0) throw new Error(`Kimi Code exited with code ${outcome.code ?? 'null'}${outcome.signal === null ? '' : ` (${outcome.signal})`}${safeErrorDetail(stderrText)}`)

    const lines = Buffer.concat(stdout).toString('utf8').split(/\r?\n/).filter(line => line.trim().length > 0)
    const assistant: string[] = []
    let actualSessionId: string | undefined
    let notificationCount = 0
    for (const line of lines) {
      let event: Record<string, unknown>
      try {
        event = record(JSON.parse(line) as unknown, 'Kimi Code stream event')
      } catch {
        throw new Error('Kimi Code stream contained invalid JSON')
      }
      if (event.role === 'assistant' && typeof event.content === 'string' && event.content.length > 0) assistant.push(event.content)
      if (event.role === 'tool') notificationCount += 1
      if (event.role === 'meta' && event.type === 'session.resume_hint' && typeof event.session_id === 'string') actualSessionId = event.session_id
    }
    const finalResponse = assistant.join('\n').trim()
    if (actualSessionId === undefined) throw new Error('Kimi Code stream did not include a session id')
    if (finalResponse.length === 0) throw new Error('Kimi Code stream did not include a final response')
    return { sessionId: actualSessionId, finalResponse, eventCount: lines.length, notificationCount }
  }

  async stop(agentId: string): Promise<void> {
    const child = this.active.get(agentId)
    if (child !== undefined) await terminateAndWait(child)
    this.ready.delete(agentId)
  }

  async close(): Promise<void> {
    await Promise.all([...this.active.values()].map(child => terminateAndWait(child)))
    this.active.clear()
    this.ready.clear()
  }
}
