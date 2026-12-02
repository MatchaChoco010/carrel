import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import type { CodexClient } from '../codex/client.ts'
import { IndexDb } from '../db/index-db.ts'
import { StateDb } from '../db/state-db.ts'
import { JobQueue } from '../jobs/queue.ts'
import { JobStore } from '../jobs/store.ts'
import { enqueueResolve, registerResolve, uploadIdOf, uploadTarget } from './job.ts'
import { readStaged, stageOriginal } from './staging.ts'
import { IngestStore } from './store.ts'

test('手元から預かった原本は、解決が失敗しても残してやり直しに使う(#344)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carrel-resolve-'))
  const state = new StateDb(join(root, 'state.sqlite'))
  const index = new IndexDb(join(root, 'index.sqlite'))
  try {
    const queue = new JobQueue(new JobStore(state.db), { maxAttempts: 1 })
    registerResolve(queue, {
      dataDir: join(root, 'data'),
      stateDir: root,
      // 原本の先頭を読む道具が無いので、解決はそこで失敗する。
      head: { python: join(root, 'python が無い'), textLayer: 'text-layer.py', pages: 'pages.py' },
      index,
      ingests: new IngestStore(state.db),
      codex: {} as CodexClient,
      model: () => 'model',
      onImported: () => {},
      linkFeed: () => {},
      resumeIngest: async () => {
        throw new Error('呼ばれない')
      },
    })
    queue.start()

    const staged = await stageOriginal(root, 'paper.pdf', Readable.from([Buffer.from('%PDF-1.7\n本文')]))
    const job = enqueueResolve(queue, uploadTarget(staged.id))
    await queue.drain()

    assert.equal(queue.get(job.id)?.state, 'failed')
    assert.notEqual(await readStaged(root, staged.id), null)
  } finally {
    state.close()
    index.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('仕事の対象から、預かった原本の識別子を取り出す', () => {
  assert.equal(uploadIdOf(uploadTarget('abc')), 'abc')
  assert.equal(uploadIdOf('https://arxiv.org/abs/2003.08934'), null)
})
