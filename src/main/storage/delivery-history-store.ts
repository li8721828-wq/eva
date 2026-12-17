import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { validate as isUuid } from 'uuid'
import { writeJsonAtomicAsync } from './atomic-file'
import type { DeliveryAttempt, DeliveryHistoryEvent, DeliveryHistoryPage } from '../../shared/types/complex-delivery'

/** Each attempt has an atomic header and an append-only public event journal. */
export class DeliveryHistoryStore {
  private readonly writes = new Map<string, Promise<unknown>>()
  constructor(private readonly directory: string) {}
  private file(id: string, extension: string) {
    if (!isUuid(id)) throw new Error('Invalid delivery attempt ID.')
    return path.join(this.directory, `${id}.${extension}`)
  }
  private serial<T>(id: string, write: () => Promise<T>): Promise<T> {
    const next = (this.writes.get(id) ?? Promise.resolve()).catch(() => undefined).then(write)
    this.writes.set(id, next)
    void next.finally(() => { if (this.writes.get(id) === next) this.writes.delete(id) }).catch(() => undefined)
    return next
  }
  async begin(input: Omit<DeliveryAttempt, 'id' | 'startedAt' | 'status'>): Promise<DeliveryAttempt> {
    const attempt: DeliveryAttempt = { ...input, id: randomUUID(), startedAt: Date.now(), status: 'running' }
    await writeJsonAtomicAsync(this.file(attempt.id, 'json'), attempt)
    return attempt
  }
  async event(id: string, event: DeliveryHistoryEvent): Promise<void> {
    await this.serial(id, async () => { await fs.appendFile(this.file(id, 'jsonl'), `${JSON.stringify(event)}\n`, 'utf8') })
  }
  async finish(attempt: DeliveryAttempt): Promise<void> {
    await this.serial(attempt.id, () => writeJsonAtomicAsync(this.file(attempt.id, 'json'), attempt))
  }
  async page(attemptId?: string, before?: number, activeIds: string[] = []): Promise<DeliveryHistoryPage> {
    const files = await fs.readdir(this.directory).catch(error => { if (error.code === 'ENOENT') return []; throw error })
    const attempts: DeliveryAttempt[] = []
    for (const file of files.filter(file => /^[\da-f-]+\.json$/i.test(file))) {
      const attempt = JSON.parse(await fs.readFile(path.join(this.directory, file), 'utf8')) as DeliveryAttempt
      if (!isUuid(attempt.id)) throw new Error('Invalid delivery history header.')
      if (attempt.status === 'running' && !activeIds.includes(attempt.id)) attempt.status = 'interrupted'
      attempts.push(attempt)
    }
    attempts.sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id))
    const selectedId = attemptId ?? attempts[0]?.id
    if (selectedId && !attempts.some(attempt => attempt.id === selectedId)) throw new Error('Delivery attempt not found.')
    const text = selectedId ? await fs.readFile(this.file(selectedId, 'jsonl'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error }) : ''
    const lines = text.split('\n')
    const incompleteTail = Boolean(lines.pop())
    const events = lines.filter(Boolean).map(line => JSON.parse(line) as DeliveryHistoryEvent)
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 0 || before > events.length)) throw new Error('Invalid history cursor.')
    const end = before ?? events.length, start = Math.max(0, end - 100)
    return { attempts, selectedId, events: events.slice(start, end), before: start || undefined, incompleteTail }
  }
}
