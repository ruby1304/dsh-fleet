import type { LogQuery } from './types.ts'

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(field + ' must be an object')
  return value as Record<string, unknown>
}

function closed(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const allowed = new Set(keys)
  const unknown = Object.keys(value).filter(key => !allowed.has(key))
  if (unknown.length > 0) throw new TypeError(field + ' has unsupported fields: ' + unknown.join(', '))
}

function optionalText(value: unknown, field: string, maximum: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim().length === 0 || value !== value.trim() || value.length > maximum) {
    throw new TypeError(`${field} must be a trimmed string of at most ${maximum} characters`)
  }
  return value
}

export function parseLogQuery(value: unknown): LogQuery {
  const raw = record(value, 'query')
  closed(raw, ['environment', 'mode', 'appId', 'executionId', 'nodeName', 'limit'], 'query')
  if (raw.environment !== 'production' && raw.environment !== 'test') throw new TypeError('query.environment must equal production or test')
  if (raw.mode !== 'latest' && raw.mode !== 'coverage' && raw.mode !== 'execution' && raw.mode !== 'node') {
    throw new TypeError('query.mode must equal latest, coverage, execution, or node')
  }
  const appId = optionalText(raw.appId, 'query.appId', 64)
  const executionId = optionalText(raw.executionId, 'query.executionId', 128)
  const nodeName = optionalText(raw.nodeName, 'query.nodeName', 256)
  const limit = raw.limit === undefined ? 10 : raw.limit
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 100) throw new TypeError('query.limit must be an integer between 1 and 100')
  if (raw.mode === 'execution') {
    if (executionId === undefined) throw new TypeError('query.executionId is required for execution mode')
    if (appId !== undefined || nodeName !== undefined) throw new TypeError('execution mode only accepts executionId')
  } else {
    if (appId === undefined) throw new TypeError(`query.appId is required for ${raw.mode} mode`)
    if (executionId !== undefined) throw new TypeError(`${raw.mode} mode does not accept executionId`)
    if (raw.mode === 'node' && nodeName === undefined) throw new TypeError('query.nodeName is required for node mode')
    if (raw.mode !== 'node' && nodeName !== undefined) throw new TypeError(`${raw.mode} mode does not accept nodeName`)
  }
  return {
    environment: raw.environment,
    mode: raw.mode,
    ...(appId === undefined ? {} : { appId }),
    ...(executionId === undefined ? {} : { executionId }),
    ...(nodeName === undefined ? {} : { nodeName }),
    limit: limit as number,
  }
}

export function buildLogQueryPrompt(query: LogQuery): string {
  const scope = query.mode === 'execution'
    ? `execution_id=${query.executionId}`
    : `app_id=${query.appId}${query.mode === 'node' ? `, node_name=${query.nodeName}` : ''}`
  return [
    '执行一次 Aibaji 业务日志只读查询。',
    `环境: ${query.environment}`,
    `模式: ${query.mode}`,
    `范围: ${scope}`,
    `条数上限: ${query.limit}`,
    '只能调用 mcp__aibaji-ops__read_logs，不得访问外部互联网，不得调用写入、试跑或发布能力。',
    '返回查询边界、是否查成、execution_id 或准确错误原文，以及可核对的日志证据。',
  ].join('\n')
}
