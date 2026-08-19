import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AuditLog } from '../src/platform/audit.ts'

describe('platform audit', () => {
  it('chains records and detects tampering on reload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-fleet-audit-'))
    const path = join(dir, 'audit.jsonl')
    const audit = new AuditLog(path)
    await audit.initialize()
    const first = await audit.append('task.queued', 'console', 'task-1', { promptHash: 'abc' })
    const second = await audit.append('task.succeeded', 'platform', 'task-1', { evidence: 'def' })
    expect(second.previousHash).toBe(first.hash)
    expect(audit.isValid()).toBe(true)

    const source = await readFile(path, 'utf8')
    await writeFile(path, source.replace('task.succeeded', 'task.failed'))
    const reloaded = new AuditLog(path)
    await reloaded.initialize()
    expect(reloaded.isValid()).toBe(false)
  })
})
