import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AuditEvent } from './types.ts'

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function eventHash(event: Omit<AuditEvent, 'hash'>): string {
  return sha256(JSON.stringify(event))
}

export class AuditLog {
  readonly path: string
  private events: AuditEvent[] = []
  private valid = true
  private writeChain: Promise<void> = Promise.resolve()

  constructor(path: string) {
    this.path = path
  }

  async initialize(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
    let source: string
    try {
      source = await readFile(this.path, 'utf8')
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    const parsed: AuditEvent[] = []
    for (const [index, line] of source.split('\n').filter(Boolean).entries()) {
      const event = JSON.parse(line) as AuditEvent
      const expectedPrevious = index === 0 ? null : parsed[index - 1]?.hash ?? null
      const { hash, ...body } = event
      if (event.sequence !== index + 1 || event.previousHash !== expectedPrevious || eventHash(body) !== hash) this.valid = false
      parsed.push(event)
    }
    this.events = parsed
  }

  isValid(): boolean {
    return this.valid
  }

  recent(limit = 100): AuditEvent[] {
    return this.events.slice(-limit).reverse()
  }

  async append(type: string, actor: string, subject: string, payload: Record<string, unknown>): Promise<AuditEvent> {
    let created: AuditEvent | undefined
    this.writeChain = this.writeChain.then(async () => {
      const body: Omit<AuditEvent, 'hash'> = {
        sequence: this.events.length + 1,
        at: new Date().toISOString(),
        type,
        actor,
        subject,
        payload,
        previousHash: this.events.at(-1)?.hash ?? null,
      }
      created = { ...body, hash: eventHash(body) }
      await appendFile(this.path, JSON.stringify(created) + '\n', { encoding: 'utf8', mode: 0o600 })
      this.events.push(created)
    })
    await this.writeChain
    return created as AuditEvent
  }
}
