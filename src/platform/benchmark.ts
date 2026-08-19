import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import type { AssertionResult, BenchmarkAssertion, BenchmarkCase, BenchmarkSuite, PlatformTask } from './types.ts'

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(field + ' must be an object')
  return value as Record<string, unknown>
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value !== value.trim()) throw new TypeError(field + ' must be a trimmed non-empty string')
  return value
}

function closed(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const allowed = new Set(keys)
  const unknown = Object.keys(value).filter(key => !allowed.has(key))
  if (unknown.length > 0) throw new TypeError(field + ' has unsupported fields: ' + unknown.join(', '))
}

function assertion(value: unknown, field: string): BenchmarkAssertion {
  const raw = record(value, field)
  const keys = Object.keys(raw).sort()
  if (keys.join(',') !== 'type,value') throw new TypeError(field + ' must contain only type and value')
  if (raw.type === 'contains' || raw.type === 'not-contains' || raw.type === 'regex') {
    const result = { type: raw.type, value: text(raw.value, field + '.value') } as BenchmarkAssertion
    if (raw.type === 'regex') new RegExp(result.value as string, 'u')
    return result
  }
  if (raw.type === 'min-length' || raw.type === 'max-duration-ms') {
    if (!Number.isInteger(raw.value) || (raw.value as number) < 0) throw new TypeError(field + '.value must be a non-negative integer')
    return { type: raw.type, value: raw.value as number }
  }
  throw new TypeError(field + '.type is unsupported')
}

function benchmarkCase(value: unknown, index: number): BenchmarkCase {
  const field = `cases[${index}]`
  const raw = record(value, field)
  closed(raw, ['id', 'name', 'prompt', 'input', 'assertions'], field)
  if (!Array.isArray(raw.assertions) || raw.assertions.length === 0) throw new TypeError(field + '.assertions must be a non-empty array')
  return {
    id: text(raw.id, field + '.id'),
    name: text(raw.name, field + '.name'),
    prompt: text(raw.prompt, field + '.prompt'),
    ...(raw.input === undefined ? {} : { input: record(raw.input, field + '.input') }),
    assertions: raw.assertions.map((item, assertionIndex) => assertion(item, `${field}.assertions[${assertionIndex}]`)),
  }
}

export function parseBenchmarkSuite(source: string): BenchmarkSuite {
  const raw = record(parseYaml(source) as unknown, 'benchmark')
  closed(raw, ['schemaVersion', 'agentId', 'name', 'cases'], 'benchmark')
  if (raw.schemaVersion !== 1) throw new TypeError('benchmark schemaVersion must equal 1')
  if (!Array.isArray(raw.cases) || raw.cases.length === 0) throw new TypeError('benchmark cases must be a non-empty array')
  const cases = raw.cases.map(benchmarkCase)
  if (new Set(cases.map(item => item.id)).size !== cases.length) throw new TypeError('benchmark case ids must be unique')
  return {
    schemaVersion: 1,
    agentId: text(raw.agentId, 'benchmark.agentId'),
    name: text(raw.name, 'benchmark.name'),
    cases,
  }
}

export async function loadBenchmarkSuite(path: string): Promise<BenchmarkSuite> {
  const source = await readFile(path, 'utf8')
  return { ...parseBenchmarkSuite(source), sourceSha256: createHash('sha256').update(source).digest('hex') }
}

export function evaluateTask(task: PlatformTask, assertions: BenchmarkAssertion[]): AssertionResult[] {
  const output = task.finalResponse ?? ''
  return assertions.map(item => {
    if (item.type === 'contains') {
      const passed = output.includes(item.value)
      return { assertion: item, passed, detail: passed ? '包含指定文本' : `缺少文本: ${item.value}` }
    }
    if (item.type === 'not-contains') {
      const passed = !output.includes(item.value)
      return { assertion: item, passed, detail: passed ? '未出现禁止文本' : `出现禁止文本: ${item.value}` }
    }
    if (item.type === 'regex') {
      const passed = new RegExp(item.value, 'u').test(output)
      return { assertion: item, passed, detail: passed ? '匹配指定格式' : `未匹配格式: ${item.value}` }
    }
    if (item.type === 'min-length') {
      const passed = output.length >= item.value
      return { assertion: item, passed, detail: `${output.length}/${item.value} 字符` }
    }
    const duration = task.durationMs ?? Number.POSITIVE_INFINITY
    const passed = duration <= item.value
    return { assertion: item, passed, detail: `${Number.isFinite(duration) ? duration : '未知'}/${item.value} ms` }
  })
}
