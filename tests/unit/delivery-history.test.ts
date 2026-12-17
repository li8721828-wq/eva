import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DeliveryHistoryStore } from '../../src/main/storage/delivery-history-store'

describe('durable delivery history', () => {
  it('keeps attempts, errors and ordered public activity across restart and paginates older events', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'eva-delivery-history-'))
    try {
      const history = new DeliveryHistoryStore(dir)
      const first = await history.begin({ checkpoint: 'analysis', previousError: '旧校验失败' })
      await Promise.all(Array.from({ length: 120 }, (_, at) => history.event(first.id, { at, kind: 'model', request: at + 1, role: 'author' })))
      await history.finish({ ...first, status: 'failed', finishedAt: Date.now(), error: '网络中断', outcome: 'analysis-failed' })
      const second = await history.begin({ checkpoint: 'analysis' })
      const restarted = new DeliveryHistoryStore(dir)
      const latest = await restarted.page()
      expect(latest.attempts).toHaveLength(2)
      expect(latest.attempts.find(item => item.id === second.id)?.status).toBe('interrupted')
      const tail = await restarted.page(first.id)
      expect(tail.events.map(event => event.at)).toEqual(Array.from({ length: 100 }, (_, i) => i + 20))
      expect(tail.before).toBe(20)
      expect(tail.attempts.find(item => item.id === first.id)).toMatchObject({ error: '网络中断', previousError: '旧校验失败', status: 'failed' })
      const older = await restarted.page(first.id, tail.before)
      expect(older.events).toHaveLength(20)
      expect(older.before).toBeUndefined()
      await fs.appendFile(path.join(dir, `${second.id}.jsonl`), '{"partial":')
      expect((await restarted.page(second.id)).incompleteTail).toBe(true)
      await expect(restarted.page('../escape')).rejects.toThrow()
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  })
})
