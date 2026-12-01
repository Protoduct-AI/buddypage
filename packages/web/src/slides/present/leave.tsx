// 外へ出る前の確かめ（TL-6a の Q10。仮。本人の答え待ち）。公開リンクの画面（並びと、そこから開いた見せる画面）で、
// スライドの中のリンクを押したときに出す。「新しいタブで開く」を押したときだけ開く。
// 行き先は、**ホスト名を大きく別の行に**（Punycode の形。キリル文字の a などは xn-- で見える）、URL の全体を下に小さく
// 見せる（TL-6a のレビュー (1)）。userinfo と向きを変える字を含む URL は、ここに来る前に押せなくしている（render.tsx の
// outsideHref）。念のため、ここでも向きを変える字は見える印に置き換える。
// 外側（暗い所）を押すと「やめる」と同じ。中の押しで焦点を板へ移さない（キーが発表に届かないように。レビュー (3)）。
// 開くときは `noopener`・`noreferrer`（開いた先に、元のページも、どこから来たかも渡さない）。
//
// 全画面の板の中でも見えるように、ポータルを使わず、呼んだ所（板の中）に置く。キーは、ここで止める（Esc でやめる。
// 板の「Esc で閉じる」「Enter で次へ」に届かせない）。Tab は2つのボタンの間を回る。閉じたら、前の焦点に戻す。
import { useLayoutEffect, useRef } from 'react'
import type { KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { BIDI_CONTROLS } from '../render'

/** 新しいタブで開く（開いた先に、元のページと、来た所を渡さない）。 */
export function openOutside(href: string): void {
  window.open(href, '_blank', 'noopener,noreferrer')
}

/** 見せる形: ホスト名（Punycode）と、向きを変える字を印に置き換えた URL の全体。読めない URL は、ホスト名なし。 */
export function leaveTarget(href: string): { host: string | null; full: string } {
  const full = href.replace(
    new RegExp(BIDI_CONTROLS.source, 'g'),
    (c) => `[U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase()}]`,
  )
  try {
    return { host: new URL(href).hostname || null, full }
  } catch {
    return { host: null, full }
  }
}

export function LeaveConfirm({
  href,
  onDone,
  onOpen = openOutside,
  returnFocus,
}: {
  href: string
  onDone(): void
  /** 開く（既定は openOutside。見せる画面は、全画面が解けても閉じない印を付けてから開く）。 */
  onOpen?: (href: string) => void
  /** 閉じた後に焦点を戻す所（見せる画面の板、押したスライドの「発表する」）。無ければ、開く前の所。 */
  returnFocus?: () => HTMLElement | null | undefined
}) {
  const cancel = useRef<HTMLButtonElement | null>(null)
  const open = useRef<HTMLButtonElement | null>(null)
  const back = useRef(returnFocus)
  back.current = returnFocus
  useLayoutEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancel.current?.focus()
    return () => {
      const to = back.current?.() ?? before
      if (to?.isConnected) to.focus()
    }
  }, [])
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      onDone()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      ;(document.activeElement === cancel.current ? open : cancel).current?.focus()
    }
  }
  const target = leaveTarget(href)
  return (
    <div
      className="slides-leave"
      data-testid="slides-leave"
      onMouseDown={(e) => {
        // ボタン以外の押しで、焦点を外（発表の板）へ移さない。外側の幕を押したら、やめる。
        if (!(e.target instanceof Element && e.target.closest('button'))) e.preventDefault()
        if (e.target === e.currentTarget) onDone()
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="slides-leave-title"
        aria-describedby="slides-leave-body slides-leave-url"
        className="slides-leave-card"
        onKeyDown={onKeyDown}
        // 板の上の押し（絵を押すと次へ）に届かせない。
        onClick={(e) => e.stopPropagation()}
      >
        <p id="slides-leave-title" className="text-h3">
          {t('slides.leave.title')}
        </p>
        <p id="slides-leave-body" className="text-small">
          {t('slides.leave.body')}
        </p>
        <div id="slides-leave-url" className="grid gap-1">
          <p className="slides-leave-host" data-testid="slides-leave-host">
            {target.host ?? t('slides.leave.noHost')}
          </p>
          <p className="slides-leave-url" data-testid="slides-leave-url">
            {target.full}
          </p>
        </div>
        <div className="slides-leave-actions">
          <Button ref={cancel} type="button" variant="outline" onClick={onDone}>
            {t('slides.leave.cancel')}
          </Button>
          <Button
            ref={open}
            type="button"
            onClick={() => {
              onOpen(href)
              onDone()
            }}
          >
            {t('slides.leave.open')}
          </Button>
        </div>
      </div>
    </div>
  )
}
