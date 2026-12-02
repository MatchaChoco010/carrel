import type { CodexClient } from '../codex/client.ts'
import type { IndexDb } from '../db/index-db.ts'
import type { JobQueue } from '../jobs/queue.ts'
import type { Job } from '../jobs/types.ts'
import type { IngestStage } from './types.ts'
import { extractArxivId } from './arxiv.ts'
import type { HeadPaths } from './head.ts'
import { ingestFromUpload, ingestFromUrl, planResume, type IngestResult } from './pipeline.ts'
import { readStaged, removeStaged } from './staging.ts'
import type { IngestStore } from './store.ts'

export const RESOLVE_JOB = 'resolve'

/** 手元から預かった原本を指す仕事の対象。URL と見分けるために印を付ける。 */
const UPLOAD_PREFIX = 'upload:'

export function uploadTarget(id: string): string {
  return `${UPLOAD_PREFIX}${id}`
}

/** 手元から預かった原本を指す仕事の対象なら、その原本の識別子を返す。 */
export function uploadIdOf(target: string): string | null {
  return target.startsWith(UPLOAD_PREFIX) ? target.slice(UPLOAD_PREFIX.length) : null
}

export type ResolveDeps = {
  dataDir: string
  /** 預かった原本の置き場を持つディレクトリ(0021)。 */
  stateDir: string
  /** 原本の先頭を読む道具(0021)。 */
  head: HeadPaths
  index: IndexDb
  ingests: IngestStore
  codex: CodexClient
  /** 解決に使う Codex のモデル。設定は動いている間に変わりうる。 */
  model: () => string
  /** 解決と取得が済んだ論文の、残りの段階を始める。 */
  onImported: (slug: string) => void
  /** フィードから取り込んだ論文を結びつける。同じ論文を二度取り込ませないため。 */
  linkFeed: (arxivId: string, slug: string) => void
  /** 失敗していた取り込みを、済んだ段階の続きから積む(#285)。 */
  resumeIngest: (slug: string, stage: IngestStage) => Promise<Job>
}

/**
 * 解決と取得を積む。
 *
 * 押した時点では論文が何かも分からないので、仕事の対象は URL である。slug が決まるのは
 * 解決の後で、そこから先の段階は slug で追う(0004)。
 */
export function enqueueResolve(queue: JobQueue, url: string): Job {
  return queue.enqueue({ kind: RESOLVE_JOB, target: url, resource: 'codex', priority: 'foreground' })
}

export function registerResolve(queue: JobQueue, deps: ResolveDeps): void {
  queue.register(RESOLVE_JOB, async (job) => {
    const url = job.target
    // 取り込みを受け付けたのは、この仕事が積まれた時刻である(#311)。
    const acceptedAt = job.createdAt
    const result = url.startsWith(UPLOAD_PREFIX)
      ? await resolveUpload(url.slice(UPLOAD_PREFIX.length), deps, acceptedAt)
      : await ingestFromUrl(url, {
          dataDir: deps.dataDir,
          index: deps.index,
          ingests: deps.ingests,
          codex: deps.codex,
          model: deps.model(),
          head: deps.head,
          acceptedAt,
        })

    const arxivId = extractArxivId(url)
    if (arxivId !== null) deps.linkFeed(arxivId, result.slug)
    if (result.kind === 'imported') {
      deps.onImported(result.slug)
      return
    }

    // 前に失敗した取り込みと同じ論文だと分かったら、続きから進める(#285)。
    //
    // 投げ直しても直らないうえ、再試行の待ちに入った仕事が「未解決」として一覧に残り、
    // 押すたびに増えていく。解決は済んでいるので、やり直すのは落ちた段階からでよい。
    if (result.state === 'failed') {
      const record = deps.ingests.get(result.slug)
      if (record === null) throw new Error(`前の取り込みが失敗している: ${result.slug}`)
      const plan = await planResume(deps.dataDir, record)
      if (plan.kind !== 'continue') {
        throw new Error(
          `前の取り込みが失敗しており、続きから進められない: ${result.slug}` +
            `${plan.kind === 'unavailable' ? ` (${plan.reason})` : ''}`,
        )
      }
      deps.ingests.resume(plan.slug, plan.stage)
      await deps.resumeIngest(plan.slug, plan.stage)
    }
  })
}

/**
 * 預かった原本から取り込む。
 *
 * 取り込みが始まらなかったときも、預かった原本を置き場に残さない(0021)。取り込みが
 * 始まったときは、取得の段階がコレクションへ移した時点で置き場から無くなっている。
 *
 * 失敗したときは残す。やり直しで使う(#344)。あきらめた仕事を捨てたときと、起動時の
 * 掃除で消える。
 */
async function resolveUpload(id: string, deps: ResolveDeps, acceptedAt: number): Promise<IngestResult> {
  const staged = await readStaged(deps.stateDir, id)
  if (staged === null) throw new Error(`預かった原本が見つからない: ${id}`)

  const result = await ingestFromUpload(staged, {
    dataDir: deps.dataDir,
    index: deps.index,
    ingests: deps.ingests,
    codex: deps.codex,
    model: deps.model(),
    head: deps.head,
    acceptedAt,
  })
  await removeStaged(deps.stateDir, id)
  return result
}
