import { mkdir } from 'node:fs/promises'
import { DeepSeekHarness, type DeepSeekHarnessOptions } from '@deepseek-ai/dsh-sdk-client'
import { KimiCodeRunner } from './kimi-runtime.ts'
import type { AgentRunResult, AgentRunner, BusinessAgentConfig } from './types.ts'

interface HarnessLike {
  start(): Promise<void>
  run(input: string, options: { sessionId: string }): Promise<{
    sessionId: string
    finalResponse: string
    events: unknown[]
    notifications: unknown[]
  }>
  close(): Promise<void>
}

export type HarnessFactory = (options: DeepSeekHarnessOptions) => HarnessLike

export class DshAgentRunner implements AgentRunner {
  private readonly harnesses = new Map<string, HarnessLike>()
  private readonly factory: HarnessFactory

  constructor(factory: HarnessFactory = options => new DeepSeekHarness(options)) {
    this.factory = factory
  }

  private async harness(agent: BusinessAgentConfig): Promise<HarnessLike> {
    if (agent.runner.kind !== 'dsh-sdk') throw new TypeError(`agent ${agent.id} is not configured for dsh-sdk`)
    const runner = agent.runner
    const existing = this.harnesses.get(agent.id)
    if (existing !== undefined) return existing
    await mkdir(runner.sessionRoot, { recursive: true, mode: 0o700 })
    const env: NodeJS.ProcessEnv = {
      DSH_AGENT_ID: agent.id,
      DSH_SESSION_ROOT: runner.sessionRoot,
      DSH_CWD: runner.cwd,
    }
    for (const name of runner.envAllowlist) {
      const value = process.env[name]
      if (value !== undefined) env[name] = value
    }
    const harness = this.factory({
      launch: {
        command: runner.command,
        args: [...runner.args, runner.cordisPath],
        cwd: runner.cwd,
        env,
        requestTimeoutMs: runner.requestTimeoutMs,
      },
      cwd: runner.cwd,
      provider: runner.provider,
      model: runner.model,
      maxTokens: runner.maxTokens,
    })
    this.harnesses.set(agent.id, harness)
    return harness
  }

  async start(agent: BusinessAgentConfig): Promise<void> {
    await (await this.harness(agent)).start()
  }

  async run(agent: BusinessAgentConfig, prompt: string, sessionId: string, signal?: AbortSignal): Promise<AgentRunResult> {
    const harness = await this.harness(agent)
    if (signal?.aborted === true) throw new Error('task canceled')
    const onAbort = (): void => { void this.stop(agent.id) }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await harness.run(prompt, { sessionId })
      if (Boolean(signal?.aborted)) throw new Error('task canceled')
      return {
        sessionId: result.sessionId,
        finalResponse: result.finalResponse,
        eventCount: result.events.length,
        notificationCount: result.notifications.length,
      }
    } catch (error: unknown) {
      await harness.close().catch(() => undefined)
      this.harnesses.delete(agent.id)
      throw error
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async stop(agentId: string): Promise<void> {
    const harness = this.harnesses.get(agentId)
    if (harness === undefined) return
    this.harnesses.delete(agentId)
    await harness.close()
  }

  async close(): Promise<void> {
    const harnesses = [...this.harnesses.values()]
    this.harnesses.clear()
    await Promise.all(harnesses.map(harness => harness.close()))
  }
}

export class PlatformAgentRunner implements AgentRunner {
  constructor(
    private readonly dsh: AgentRunner = new DshAgentRunner(),
    private readonly kimi: AgentRunner = new KimiCodeRunner(),
  ) {}

  private runner(agent: BusinessAgentConfig): AgentRunner {
    return agent.runner.kind === 'kimi-code' ? this.kimi : this.dsh
  }

  async start(agent: BusinessAgentConfig): Promise<void> {
    await this.runner(agent).start(agent)
  }

  async run(agent: BusinessAgentConfig, prompt: string, sessionId: string, signal?: AbortSignal): Promise<AgentRunResult> {
    return await this.runner(agent).run(agent, prompt, sessionId, signal)
  }

  async stop(agentId: string): Promise<void> {
    await Promise.all([this.dsh.stop(agentId), this.kimi.stop(agentId)])
  }

  async close(): Promise<void> {
    await Promise.all([this.dsh.close(), this.kimi.close()])
  }
}
