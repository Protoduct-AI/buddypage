// 「軽くする」（世代替え。TC-2。SPEC v07 6.5「持ち主・編集者の『軽くする』」）の画面の部品。ボード・シート・スライドが使う。
// - `CompactButton`: 本体の `POST /api/artifacts/:id/compact` を呼ぶ。部屋が入れ替わると、つながっている全員の画面が、
//   つなぎ口（lib/room-provider.ts）で新しい世代に取り替わる（未送信の変更は当て直す）。編集の人にだけ出す（呼ぶ側が決める）。
// - `RebaseNotice`: 当て直せなかった変更があったときの知らせ（数だけ。文字は `UnsentText` で見せる）。
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { ApiError, api } from '@/lib/api'
import { settleRoom } from '@/lib/room-settle'

export function CompactButton({
  artifactId,
  variant = 'default',
}: {
  artifactId: string
  variant?: 'default' | 'secondary'
}) {
  const [busy, setBusy] = useState(false)
  const run = () => {
    setBusy(true)
    // TY-1 の S4: 今の中身だけを写す。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
    settleRoom(artifactId)
      .then(() => api.post(`/api/artifacts/${encodeURIComponent(artifactId)}/compact`))
      .then(
        () => {
          setBusy(false)
          toast.success(t('compact.done'))
        },
        (error: unknown) => {
          setBusy(false)
          const code = error instanceof ApiError ? error.message : ''
          toast.error(
            t(
              code === 'compact_too_soon'
                ? 'compact.tooSoon'
                : code === 'compact_nothing'
                  ? 'compact.nothing'
                  : 'compact.failed',
            ),
          )
        },
      )
  }
  return (
    <Button
      type="button"
      variant={variant}
      onClick={run}
      disabled={busy}
      title={t('compact.hint')}
      data-testid="compact-button"
    >
      {busy ? t('compact.busy') : t('compact.button')}
    </Button>
  )
}

export function RebaseNotice({ count, onDismiss }: { count: number; onDismiss: () => void }) {
  const title = t('compact.rebased.title')
  return (
    <section
      role="alert"
      aria-label={title}
      data-testid="rebase-notice"
      className="grid gap-3 rounded-(--radius-box) bg-(--color-warn-wash) px-5 py-4"
    >
      <p className="text-ui font-semibold">{title}</p>
      <p className="text-small text-(--color-text-sub)">{t('compact.rebased.body', { count })}</p>
      <div>
        <Button type="button" variant="secondary" onClick={onDismiss}>
          {t('compact.dismiss')}
        </Button>
      </div>
    </section>
  )
}
