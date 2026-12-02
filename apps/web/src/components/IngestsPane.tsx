import { Check, CircleDashed, Ellipsis, Eraser, Loader2, RotateCcw, Square, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Ingest, type IngestStage } from '../api.ts'
import { clockFor, stageElapsed, stageState, totalElapsed } from '../ingest-timing.ts'

export type IngestsPaneProps = {
  ingests: Ingest[]
  /**
   * まだ記録になっていない取り込み(#230)。
   *
   * 記録ができるのは解決が終わって slug が決まってからなので、それまでの数十秒は
   * 押した相手が画面に出ない。積んである解決の仕事をそのまま出す。
   *
   * あきらめた解決の仕事も出す(#340)。出さないと、頼んだ論文が何も言わずに消える。
   */
  waiting: WaitingResolve[]
  /** 記録を消した後に一覧を読み直す。 */
  onChanged: () => void
}

type WaitingResolve = {
  id: number
  target: string
  createdAt: number
  updatedAt: number
  running: boolean
  failed: boolean
  lastError: string | null
}

const ICON = 14

/** 取り込みが進む順。 */
const STAGES: IngestStage[] = [
  'resolve',
  'fetch',
  'convert',
  'verify',
  'bibliography',
  'translate',
  'references',
  'register',
]

const STAGE_LABEL: Record<IngestStage, string> = {
  resolve: '解決',
  fetch: '取得',
  convert: '変換',
  verify: '照合',
  bibliography: '書誌',
  translate: '翻訳',
  references: '参考文献',
  register: '登録',
}

function duration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}秒`
  return `${Math.floor(seconds / 60)}分${String(seconds % 60).padStart(2, '0')}秒`
}

/**
 * 経過時間を毎秒進めるための刻み。
 *
 * 取り込みの記録を読み直す間隔に合わせると、経過時間が飛び飛びに増えて止まって
 * 見える。表示する時刻は記録の取得とは別に進める。
 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [active])
  return active ? now : Date.now()
}

/**
 * まだ記録になっていない取り込みを、記録と同じ形に組み立てる(#230)。
 *
 * slug は解決が終わるまで決まらないので `未解決` と出し、解決の段階だけが走っている
 * 状態にする。進みの見た目を他と変えないためである。
 */
function pending(job: WaitingResolve): Ingest {
  return {
    slug: '未解決',
    sourceUrl: job.target,
    stage: 'resolve',
    status: job.failed ? 'failed' : 'inProgress',
    // 失敗した行は、どの論文の取り込みだったかを題の欄に出す(#340)。
    title: job.failed ? job.target : null,
    // 原本をまだ取っていないので、ページ数は分からない(#328)。
    pages: null,
    startedAt: job.createdAt,
    updatedAt: job.failed ? job.updatedAt : job.createdAt,
    lastError: job.lastError,
    // 解決の仕事が枠を待っているのか走っているのかを、そのまま段階の状態にする(0026)。
    stages: [
      {
        stage: 'resolve',
        queuedAt: job.createdAt,
        startedAt: job.running || job.failed ? job.createdAt : null,
        finishedAt: null,
      },
    ],
  }
}


export function IngestsPane({ ingests, waiting, onChanged }: IngestsPaneProps) {
  const now = useNow(ingests.some((i) => i.status === 'inProgress') || waiting.length > 0)
  const [busy, setBusy] = useState(false)
  /** やり直しを断られた理由。走っている取り込みや、原本の残っていないものがある。 */
  const [error, setError] = useState<string | null>(null)
  /** 止め終わるのを待っている取り込み(#329)。待つ間、その行に断りを出す。 */
  const [stopping, setStopping] = useState<Set<string>>(() => new Set())
  /** 止める前に確かめている取り込み。押し間違いで途中の成果を捨てないため(#329)。 */
  const [confirming, setConfirming] = useState<string | null>(null)
  const done = ingests.filter((i) => i.status === 'done').length

  const clear = (): void => {
    setBusy(true)
    void api
      .clearIngests()
      .then(onChanged)
      .finally(() => setBusy(false))
  }

  /**
   * 失敗した取り込みを続きから積み直す(#285)。
   *
   * 解決が済んでいるなら、そこからやり直す必要は無い。どの段階から始めるかはサーバーが
   * 成果物を見て決める。
   */
  const retry = (slug: string): void => run(() => api.retryIngest(slug))

  /** 記録になる前に落ちた取り込みを、解決からやり直す・捨てる(#340)。 */
  const retryResolve = (id: number): void => run(() => api.retryJob(id))
  const discardResolve = (id: number): void => run(() => api.discardJob(id))

  const run = (action: () => Promise<unknown>): void => {
    setBusy(true)
    setError(null)
    void action()
      .then(onChanged)
      .catch((error: unknown) => setError(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false))
  }

  /**
   * 取り込みを捨てる。走っているものは止めてから捨てる(#223、#329)。
   *
   * 止まるまで待つので、Codex を使う段階では返るまでに 1 分ほどかかることがある。
   * その間ボタンは押せなくなる。
   */
  const discard = (slug: string): void => {
    setBusy(true)
    setStopping((previous) => new Set(previous).add(slug))
    void api
      .discardIngest(slug)
      .then(onChanged)
      .catch((error: unknown) => setError(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        setBusy(false)
        setStopping((previous) => {
          const next = new Set(previous)
          next.delete(slug)
          return next
        })
      })
  }

  if (ingests.length === 0 && waiting.length === 0) {
    return <p className="empty">取り込み中の論文はありません</p>
  }

  // 待っているものを先に置く。押した直後のものが目に入るようにするためである。
  // 記録になっていない行は slug を持たないので止められない(#329)。あきらめた解決の仕事だけは、
  // 仕事の番号で捨てられる(#340)。
  const rows = [
    ...waiting.map((job) => ({ key: `waiting-${job.id}`, ingest: pending(job), recorded: false, jobId: job.id })),
    ...ingests.map((ingest) => ({ key: ingest.slug, ingest, recorded: true, jobId: null })),
  ]

  return (
    <div className="ingests">
      {error === null ? null : <p className="error">{error}</p>}
      {done > 0 && (
        <div className="ingests__actions">
          <button type="button" onClick={clear} disabled={busy}>
            {busy ? <Loader2 size={ICON} className="spin" aria-hidden /> : <Eraser size={ICON} aria-hidden />}
            完了した {done} 件の記録を消す
          </button>
        </div>
      )}
      {rows.map(({ key, ingest, recorded, jobId }) => {
        const byStage = new Map(ingest.stages.map((s) => [s.stage, s]))
        const at = STAGES.indexOf(ingest.stage)
        const clock = clockFor(ingest, now)
        const total = totalElapsed(ingest, now)

        return (
          <article key={key} className={`ingest ingest--${ingest.status}`} title={ingest.sourceUrl}>
            <header>
              <code>{ingest.slug}</code>
              {/* 章のつもりで本を一冊取ってきていないかを、変換が始まる前に見せる(#328)。 */}
              {ingest.pages !== null && <span className="ingest__pages">{ingest.pages} ページ</span>}
              <span className="ingest__total">{duration(total)}</span>
              {/* 失敗した取り込みは、続きからやり直せる(#285)。 */}
              {recorded && ingest.status === 'failed' && (
                <button
                  type="button"
                  className="ingest__retry"
                  onClick={() => retry(ingest.slug)}
                  disabled={busy}
                  title="この取り込みを続きからやり直す"
                  aria-label={`${ingest.slug} の取り込みをやり直す`}
                >
                  <RotateCcw size={ICON} aria-hidden />
                </button>
              )}
              {/* 記録になる前に落ちた取り込みは、解決からやり直す(#340)。預かった原本は
                  最初の失敗で置き場から消えているので、手元から入れたものはやり直せない。 */}
              {jobId !== null && ingest.status === 'failed' && !ingest.sourceUrl.startsWith('upload:') && (
                <button
                  type="button"
                  className="ingest__retry"
                  onClick={() => retryResolve(jobId)}
                  disabled={busy}
                  title="この取り込みを解決からやり直す"
                  aria-label={`${ingest.sourceUrl} の取り込みをやり直す`}
                >
                  <RotateCcw size={ICON} aria-hidden />
                </button>
              )}
              {jobId !== null && ingest.status === 'failed' && (
                <button
                  type="button"
                  className="ingest__discard"
                  onClick={() => discardResolve(jobId)}
                  disabled={busy}
                  title="この取り込みを捨てる"
                  aria-label={`${ingest.sourceUrl} の取り込みを捨てる`}
                >
                  <Trash2 size={ICON} aria-hidden />
                </button>
              )}
              {/* 失敗した取り込みは、捨てると半端な成果物も消える(#223)。 */}
              {recorded && ingest.status === 'failed' && (
                <button
                  type="button"
                  className="ingest__discard"
                  onClick={() => discard(ingest.slug)}
                  disabled={busy}
                  title="この取り込みを捨てる"
                  aria-label={`${ingest.slug} の取り込みを捨てる`}
                >
                  <Trash2 size={ICON} aria-hidden />
                </button>
              )}
              {/* 走っている取り込みは、止めて残骸ごと捨てられる(#329)。 */}
              {recorded && ingest.status === 'inProgress' && (
                <button
                  type="button"
                  className="ingest__stop"
                  onClick={() => setConfirming(ingest.slug)}
                  disabled={busy}
                  title="この取り込みを止めて捨てる"
                  aria-label={`${ingest.slug} の取り込みを止める`}
                >
                  <Square size={ICON} aria-hidden />
                </button>
              )}
            </header>

            {confirming === ingest.slug && (
              <p className="ingest__confirm">
                この取り込みを止めて、途中までの成果物も捨てます。止まるまでに 1 分ほどかかることがあります。
                <button
                  type="button"
                  onClick={() => {
                    setConfirming(null)
                    discard(ingest.slug)
                  }}
                >
                  止める
                </button>
                <button type="button" onClick={() => setConfirming(null)}>
                  やめる
                </button>
              </p>
            )}

            {stopping.has(ingest.slug) && <p className="ingest__confirm">止めています。</p>}

            <ol className="ingest__stages">
              {STAGES.map((stage, index) => {
                const record = byStage.get(stage)
                const failed = ingest.status === 'failed' && index === at
                // 段階の状態は記録の 3 つの時刻だけで決まる(0026)。記録が無ければ、まだ来ていない。
                const state = record === undefined ? null : stageState(record)
                const done = state === 'done'
                const running = state === 'running'
                const queued = state === 'queued'
                // 待っている段階に所要時間は無い。出すのは走った時間だけである。
                const elapsed = record === undefined || record.startedAt === null ? null : stageElapsed(record, clock)

                return (
                  <li
                    key={stage}
                    className={`ingest__stage ${done ? 'done' : ''} ${running && !failed ? 'running' : ''} ${queued ? 'queued' : ''} ${failed ? 'failed' : ''}`}
                  >
                    <span className="ingest__mark">
                      {failed ? (
                        <X size={ICON} aria-hidden />
                      ) : done ? (
                        <Check size={ICON} aria-hidden />
                      ) : running ? (
                        <Loader2 size={ICON} className="spin" aria-hidden />
                      ) : queued ? (
                        <Ellipsis size={ICON} aria-hidden />
                      ) : (
                        <CircleDashed size={ICON} aria-hidden />
                      )}
                    </span>
                    <span className="ingest__label">{STAGE_LABEL[stage]}</span>
                    <span className="ingest__time">{elapsed === null ? '' : duration(elapsed)}</span>
                  </li>
                )
              })}
            </ol>

            {/* 失敗した取り込みは、題を添えて探し直せるようにする(#279)。 */}
            {ingest.status === 'failed' && ingest.title !== null && (
              <p className="ingest__title">{ingest.title}</p>
            )}
            {ingest.lastError === null ? null : <p className="error">{ingest.lastError}</p>}
          </article>
        )
      })}
    </div>
  )
}
