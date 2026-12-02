import type { JobOptions } from '../jobs/types.ts'
import type { IngestStore } from './store.ts'

/**
 * 取り込みの段階の仕事を、キューがあきらめたときに取り込みを失敗にする(#339)。
 *
 * 実行中の取り込みだけを失敗にする。取り込みが終わった論文へ段階を積み直したときに
 * 失敗しても、終わった取り込みを失敗へ戻さない。
 */
export function failIngestOnGiveUp(ingests: IngestStore): JobOptions {
  return {
    onGiveUp: (job, error) => {
      const record = ingests.get(job.target)
      if (record === null || record.status !== 'inProgress') return
      ingests.fail(job.target, error instanceof Error ? error.message : String(error))
    },
  }
}
