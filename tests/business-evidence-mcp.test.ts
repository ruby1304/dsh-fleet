import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

interface RpcResponse { id: number; result?: { content?: Array<{ text?: string }>; tools?: Array<{ name?: string }> } }

async function callServer(catalog: string, requests: unknown[]): Promise<RpcResponse[]> {
  const child = spawn('/usr/bin/python3', ['scripts/business-evidence-mcp.py'], {
    cwd: process.cwd(),
    env: { ...process.env, DSH_BUSINESS_EVIDENCE_CATALOG: catalog },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  for (const request of requests) child.stdin.write(JSON.stringify(request) + '\n')
  child.stdin.end()
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  if (code !== 0) throw new Error(`evidence MCP exited ${code}: ${stderr}`)
  return stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as RpcResponse)
}

describe('business evidence MCP', () => {
  it('returns only a catalogued bundle whose content hash and identity match', async () => {
    const root = await mkdtemp(join(tmpdir(), 'business-evidence-'))
    const bundle = JSON.stringify({ work_item_id: 'fixture-bundle', value: 42 }) + '\n'
    const bundlePath = join(root, 'bundle.json')
    const catalogPath = join(root, 'catalog.json')
    await writeFile(bundlePath, bundle)
    await writeFile(catalogPath, JSON.stringify({
      schemaVersion: 1,
      bundles: { 'fixture-bundle': { path: 'bundle.json', sha256: createHash('sha256').update(bundle).digest('hex') } },
    }))
    const responses = await callServer(catalogPath, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_business_evidence', arguments: { bundle_id: 'fixture-bundle' } } },
    ])
    expect(responses[1]?.result?.tools?.[0]?.name).toBe('read_business_evidence')
    const result = JSON.parse(responses[2]?.result?.content?.[0]?.text ?? '{}') as { bundleId?: string; evidence?: { value?: number } }
    expect(result).toMatchObject({ bundleId: 'fixture-bundle', evidence: { value: 42 } })
  })
})
