// 空のボードの案内（T3a-6。T3a-5 の報告 4章の 12）。描ける人だけに、場面の真ん中に出す。押せない（下の描く部品の操作を
// じゃましない）。何か1つでも置かれたら消える。
import { StickyNote } from 'lucide-react'
import { t } from '@/i18n'

export function EmptyHint() {
  return (
    <div
      className="pointer-events-none absolute inset-0 z-[1] grid place-items-center px-6"
      data-testid="board-empty-hint"
    >
      <div className="grid max-w-sm justify-items-center gap-3 text-center">
        <span
          aria-hidden="true"
          className="grid size-12 place-items-center rounded-(--radius-sticky) bg-(--color-bg-sunken) text-(--color-text-sub)"
        >
          <StickyNote className="size-6" />
        </span>
        <h2 className="text-ui font-semibold">{t('board.empty.title')}</h2>
        <p className="text-small text-(--color-text-sub)">{t('board.empty.body')}</p>
      </div>
    </div>
  )
}
