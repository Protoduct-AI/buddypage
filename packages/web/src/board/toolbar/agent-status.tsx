// エージェントの書き込みの様子（T3a-6。SPEC v06 W18「作業が終わると Done」）。帯の上、真ん中に出す小さな札。
// - エージェントが書いている間（部屋の awareness にエージェントが居る間）: 「〇〇 が書いています」（点が脈打つ。動きを減らす
//   設定では止まる）。場面には、部屋が置いたエージェントのカーソル（canvas.tsx の collaborators）。
// - 居なくなったら: 「✓ 完了」を少しの間（DONE_MS）出す。読み上げは「〇〇 の書き込みが終わりました」。
// 様子の決め方は tools.ts の `stepActivity`（単体テスト）。
import { Check } from 'lucide-react'
import { useEffect, useMemo, useReducer, useState } from 'react'
import { t } from '@/i18n'
import type { Peer } from '@/doc/presence'
import { type AgentActivity, type AgentSeen, IDLE, stepActivity } from './tools'

/** 「完了」を出しておく時間（ミリ秒）。 */
export const DONE_MS = 6000

export function useAgentActivity(peers: readonly Peer[]): AgentActivity {
  const agents = useMemo<AgentSeen[]>(
    () =>
      peers
        .filter((p) => p.kind === 'agent')
        .map((p) => ({ clientId: p.clientId, name: p.name ?? t('board.agent.unnamed') })),
    [peers],
  )
  const [activity, step] = useReducer(stepActivity, IDLE)
  useEffect(() => step(agents), [agents])
  return activity
}

export function AgentStatus({ activity, raised }: { activity: AgentActivity; raised: boolean }) {
  // 「完了」は、出てから DONE_MS で消す（同じ名前で2回目の完了が来たら、また出す）。
  const [shownDone, setShownDone] = useState<AgentActivity | null>(null)
  useEffect(() => {
    if (activity.done === null) {
      setShownDone(null)
      return
    }
    setShownDone(activity)
    const timer = setTimeout(() => setShownDone(null), DONE_MS)
    return () => clearTimeout(timer)
  }, [activity])

  const writing = activity.writing.length > 0
  const done = !writing && shownDone !== null && shownDone.done !== null
  return (
    <div
      // 帯がある（編集できる人）ときは帯の上に、無いときは下に出す。
      className={`pointer-events-none absolute inset-x-0 z-10 flex justify-center px-4 ${raised ? 'bottom-20' : 'bottom-4'}`}
    >
      {/* 読み上げの場所は、いつも置いておく（中身が変わると読まれる）。 */}
      <div role="status" aria-live="polite" data-testid="board-agent-status">
        {writing ? (
          <p className="flex items-center gap-2 rounded-(--radius-full) border border-(--color-line-float) bg-(--color-bg-paper) px-4 py-2 text-small shadow-(--shadow-float)">
            <span
              aria-hidden="true"
              className="size-2 rounded-(--radius-full) bg-(--color-agent) motion-safe:animate-pulse"
            />
            {t('board.agent.writing', { name: activity.writing.join('、') })}
          </p>
        ) : done ? (
          <p className="flex items-center gap-2 rounded-(--radius-full) border border-(--color-line-float) bg-(--color-bg-paper) px-4 py-2 text-small shadow-(--shadow-float)">
            <Check aria-hidden="true" className="size-4" />
            <span aria-hidden="true">{t('board.agent.done')}</span>
            <span className="sr-only">{t('board.agent.doneLong', { name: shownDone.done ?? '' })}</span>
          </p>
        ) : null}
      </div>
    </div>
  )
}
