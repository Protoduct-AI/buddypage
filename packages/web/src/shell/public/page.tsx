// 公開リンクの画面の、ページの所（TP-4。SPEC v07 4.5）。絵は、本体の公開の画面の中の枠で見せる（中身のオリジンの URL を、
// 人に渡せる形にしない）。枠の上に、いつも帯（「利用者が作ったもの。パスワードなどを入力しない」）と、作った組織の名前。
// 読むだけ。部屋にはつながない。描く部品は、ページのときだけ読み込む（束を分ける）。
import { isPageFormat } from '@app/shared'
import { ShieldAlert } from 'lucide-react'
import { Suspense, lazy, useEffect, useState } from 'react'
import { t } from '@/i18n'
import { contentOrigin as loadContentOrigin } from '@/doc/diagram/render'
import { usePageFit } from '@/page/fit-height'

/** 文字の向きを変える字（埋め込み・上書き・隔離・向きの印）を除く。 */
export const withoutBidiControls = (text: string): string =>
  text.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')

/** 「利用者が作ったもの」の帯と、作った組織の名前（ページと、HTML のスライドがあるデッキ。TG-5）。 */
export function UserMadeBanner({ orgName, text }: { orgName?: string | null; text?: string }) {
  return (
    <p
      role="note"
      data-testid="page-public-banner"
      className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-(--radius-box) bg-(--color-warn-wash) px-4 py-3 text-small text-(--color-text)"
    >
      <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
      <span className="min-w-0 flex-1">
        <span className="font-semibold">{text ?? t('page.public.banner')}</span>
        {orgName ? (
          <span className="block text-(--color-text-sub)">
            {t('page.public.by')}{' '}
            {/* 組織の名前は人が付けた文字。向きを変える字で帯の文の並びを入れ替えられないよう、字を除き、bdi で切る。 */}
            <bdi data-testid="page-public-org">{withoutBidiControls(orgName)}</bdi>
          </span>
        ) : null}
      </span>
    </p>
  )
}

const PageView = lazy(() => import('@/page/page-view').then((m) => ({ default: m.PageView })))

export function PublicPageKind({
  format,
  source,
  title,
  orgName,
}: {
  format: unknown
  source: unknown
  title: string
  orgName?: string | null
}) {
  const [origin, setOrigin] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    loadContentOrigin().then((value) => live && setOrigin(value))
    return () => {
      live = false
    }
  }, [])
  const text = typeof source === 'string' ? source : ''
  const fit = usePageFit()
  return (
    <section className="grid gap-3" aria-label={t('page.label')} data-slot="public-page">
      <UserMadeBanner orgName={orgName} />
      <Suspense
        fallback={
          <p role="status" className="text-small text-muted-foreground">
            {t('page.loading')}
          </p>
        }
      >
        <PageView
          className={fit ? 'min-h-[75dvh]' : 'h-[75dvh]'}
          contentOrigin={origin}
          format={isPageFormat(format) ? format : 'html'}
          source={text}
          title={title}
        />
      </Suspense>
    </section>
  )
}
