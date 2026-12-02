import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { StateDb } from '../db/state-db.ts'
import { JobQueue } from '../jobs/queue.ts'
import { JobStore } from '../jobs/store.ts'
import { failIngestOnGiveUp } from './give-up.ts'
import { IngestStore } from './store.ts'

function harness() {
  const root = mkdtempSync(join(tmpdir(), 'carrel-give-up-'))
  const state = new StateDb(join(root, 'state.sqlite'))
  const ingests = new IngestStore(state.db)
  const queue = new JobQueue(new JobStore(state.db), { retryDelayMs: 0, maxAttempts: 3 })
  ingests.start({ slug: 'a2020-x', sourceUrl: 'https://arxiv.org/abs/2003.08934', arxivId: '2003.08934', originalUrl: null })
  ingests.resume('a2020-x', 'translate')
  return {
    ingests,
    queue,
    close: () => {
      state.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

test('途中で失敗しても、やり直しで成功すれば取り込みは失敗にならずに次へ進む(#339)', async () => {
  const h = harness()
  try {
    const seen: string[] = []
    let runs = 0
    h.queue.register(
      'translate',
      async (job) => {
        seen.push(h.ingests.get(job.target)?.status ?? 'none')
        runs += 1
        if (runs === 1) throw new Error('上限に当たった')
        h.ingests.advance(job.target, 'references')
      },
      failIngestOnGiveUp(h.ingests),
    )
    h.queue.start()
    h.queue.enqueue({ kind: 'translate', target: 'a2020-x', resource: 'codex' })
    await h.queue.drain()

    // やり直しのときも取り込みは実行中のままである。
    assert.deepEqual(seen, ['inProgress', 'inProgress'])
    const record = h.ingests.get('a2020-x')
    assert.equal(record?.status, 'inProgress')
    assert.equal(record?.stage, 'references')
  } finally {
    h.close()
  }
})

test('最後の試行も失敗したら、取り込みを失敗にする(#339)', async () => {
  const h = harness()
  try {
    const seen: string[] = []
    h.queue.register(
      'translate',
      async (job) => {
        seen.push(h.ingests.get(job.target)?.status ?? 'none')
        throw new Error('落ちた')
      },
      failIngestOnGiveUp(h.ingests),
    )
    h.queue.start()
    h.queue.enqueue({ kind: 'translate', target: 'a2020-x', resource: 'codex' })
    await h.queue.drain()

    assert.deepEqual(seen, ['inProgress', 'inProgress', 'inProgress'])
    const record = h.ingests.get('a2020-x')
    assert.equal(record?.status, 'failed')
    assert.equal(record?.lastError, '落ちた')
    assert.equal(h.queue.hasLive('a2020-x'), false)
  } finally {
    h.close()
  }
})

test('終わった取り込みへ積み直した段階が失敗しても、取り込みは終わったままにする', async () => {
  const h = harness()
  try {
    h.ingests.finish('a2020-x')
    h.queue.register(
      'references',
      async () => {
        throw new Error('落ちた')
      },
      failIngestOnGiveUp(h.ingests),
    )
    h.queue.start()
    h.queue.enqueue({ kind: 'references', target: 'a2020-x', resource: 'codex' })
    await h.queue.drain()

    assert.equal(h.ingests.get('a2020-x')?.status, 'done')
  } finally {
    h.close()
  }
})
