#!/usr/bin/env node
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createPlatformService } from './controller.ts'
import { startAgentPlatformHttp } from './http.ts'

function argument(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index === -1 ? fallback : process.argv[index + 1]
}

function argumentsFor(name: string): string[] {
  return process.argv.flatMap((value, index) => value === name && process.argv[index + 1] !== undefined ? [process.argv[index + 1] as string] : [])
}

function integer(value: string | undefined, field: string): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) throw new TypeError(`${field} must be an integer between 0 and 65535`)
  return parsed
}

async function secret(path: string): Promise<string> {
  try {
    const value = (await readFile(path, 'utf8')).trim()
    if (value.length < 32) throw new Error('token file must contain at least 32 characters')
    await chmod(path, 0o600)
    return value
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const value = randomBytes(32).toString('base64url')
    await writeFile(path, value + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    return value
  }
}

const configPath = resolve(argument('--config', process.env.DSH_AGENT_PLATFORM_CONFIG) ?? '')
if (configPath === resolve('')) throw new TypeError('use --config <path> or set DSH_AGENT_PLATFORM_CONFIG')
const host = argument('--host', '127.0.0.1') as string
const port = integer(argument('--port', '3214'), 'port')
const tokenPath = resolve(argument('--a2a-token-file', process.env.DSH_AGENT_PLATFORM_A2A_TOKEN_FILE ?? resolve(dirname(configPath), 'a2a.token')) as string)
const a2aToken = await secret(tokenPath)
const consoleTokenPath = resolve(argument('--console-token-file', process.env.DSH_AGENT_PLATFORM_CONSOLE_TOKEN_FILE ?? resolve(dirname(configPath), 'console.token')) as string)
const consoleToken = await secret(consoleTokenPath)
const allowedOrigins = [
  ...argumentsFor('--allowed-origin'),
  ...(process.env.DSH_AGENT_PLATFORM_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
]
const publicOrigin = argument('--public-origin', process.env.DSH_AGENT_PLATFORM_PUBLIC_ORIGIN)
const service = createPlatformService(configPath)
const http = await startAgentPlatformHttp({
  service,
  host,
  port,
  consoleToken,
  a2aToken,
  allowedOrigins,
  ...(publicOrigin === undefined ? {} : { publicOrigin }),
})

process.stdout.write(`Aibaji 业务 Agent: ${http.url}/#token=${consoleToken}\n`)
process.stdout.write(`Console token: ${consoleTokenPath}\n`)
process.stdout.write(`A2A token: ${tokenPath}\n`)

let closing = false
const close = async (): Promise<void> => {
  if (closing) return
  closing = true
  await http.close()
  await service.close()
}
process.once('SIGINT', () => { void close().finally(() => process.exit(0)) })
process.once('SIGTERM', () => { void close().finally(() => process.exit(0)) })
