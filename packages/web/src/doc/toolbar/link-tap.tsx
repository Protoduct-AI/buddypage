// スマホでリンクを押したときの吹き出し（2026-12-11。iPhone で、リンクを押すとカーソルとキーボードが出るだけで、
// 開く手段が無かった）。
//
// - 指で（タッチで）本文のリンクを軽く押したときだけ出す。マウス・ペンの押し方、長押し、なぞり（スクロール）は今までどおり。
//   パソコンの動きは変えない（リンクを押すとカーソルが入る。開くのは帯のリンクの窓や Ctrl/⌘+K から）。
// - 押した時のブラウザーの既定（カーソルを置いて焦点を入れる＝キーボードが出る）を止める。焦点は吹き出しの「開く」へ。
// - 中身: リンク先の短い表示、「開く」（新しいタブ。決まり isSafeUrl に合うものだけ。rel=noopener noreferrer）、
//   （文書の中の場所 #… は同じタブで飛ぶ）「編集」（リンクの窓と同じ中身 LinkForm。押したリンクの範囲を選んでから出す）。
// - 吹き出しの外を押せば閉じ、その押した所は今までどおり（カーソルが入る）。Esc で閉じる。字のキーを押したら閉じて
//   本文へ戻る（その字は本文に入る）。押す前に本文に焦点があったときだけ、閉じた後に本文へ焦点を戻す。
// - 打てないとき（閲覧・コメントの人、「閲覧する」を選んだとき）は、この吹き出しを使わない。本文は書き換えられない形
//   （contenteditable=false）なので、リンクを押せばブラウザーがそのまま新しいタブで開く。
import { isSafeUrl } from '@app/editor'
import type { DocEditor } from '@app/editor/browser'
import { ExternalLink, Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { t } from '@/i18n'
import { LinkForm } from './link-popover'

/** 押したと見なす動きの幅（px）と長さ（ms）。これを越えたら、なぞり・長押しとして、ブラウザーに任せる。 */
const TAP_MOVE = 10
const TAP_TIME = 500

/** 吹き出しに出す短いリンク先（https:// と末尾の / を外す。mailto: は宛先だけ）。 */
export function shortHref(href: string): string {
  if (href.startsWith('mailto:')) return href.slice('mailto:'.length)
  return href.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

/** 押した所が、本文のリンクか（本文の外・リンクの外なら null）。 */
export function linkOf(target: EventTarget | null, host: HTMLElement): HTMLAnchorElement | null {
  if (!(target instanceof Element)) return null
  const a = target.closest('a[href]')
  return a instanceof HTMLAnchorElement && host.contains(a) ? a : null
}

interface Tapped {
  link: HTMLAnchorElement
  href: string
  /** 押す前に本文に焦点があったか（閉じた後に戻すため）。 */
  wasFocused: boolean
}

export function LinkTap({ editor, host }: { editor: DocEditor; host: HTMLElement | null }) {
  const [tapped, setTapped] = useState<Tapped | null>(null)
  const [editing, setEditing] = useState(false)
  const anchor = useRef<HTMLAnchorElement | null>(null)
  // 閉じた後に本文へ焦点を戻すか（Esc・字のキー・編集を終えたとき）。外を押して閉じたときは、押した所に任せる。
  const backToEditor = useRef(false)
  // 開いている吹き出し（開いたまま別のリンクを押したとき、焦点は吹き出しにあるので、前の「本文に焦点があったか」を引き継ぐ）。
  const current = useRef<Tapped | null>(null)
  current.current = tapped

  useEffect(() => {
    if (!host) return
    let start: { link: HTMLAnchorElement; x: number; y: number; at: number; wasFocused: boolean } | null = null
    const onStart = (event: TouchEvent) => {
      start = null
      if (event.touches.length !== 1 || !editor.isEditable() || editor.isComposing()) return
      const link = linkOf(event.target, host)
      if (!link) return
      const touch = event.touches[0]!
      start = {
        link,
        x: touch.clientX,
        y: touch.clientY,
        at: event.timeStamp,
        wasFocused: current.current?.wasFocused ?? host.contains(document.activeElement),
      }
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!start || !touch) return
      if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > TAP_MOVE) start = null
    }
    const onEnd = (event: TouchEvent) => {
      const began = start
      start = null
      if (!began || event.touches.length > 0 || event.timeStamp - began.at > TAP_TIME) return
      if (!editor.isEditable() || linkOf(event.target, host) !== began.link) return
      const href = began.link.getAttribute('href') ?? ''
      // 既定（カーソルを置く・焦点を入れる・キーボードを出す。続くマウスの出来事とクリック）を止める。
      event.preventDefault()
      anchor.current = began.link
      backToEditor.current = false
      setEditing(false)
      setTapped({ link: began.link, href, wasFocused: began.wasFocused })
    }
    const onCancel = () => {
      start = null
    }
    host.addEventListener('touchstart', onStart, { passive: true })
    host.addEventListener('touchmove', onMove, { passive: true })
    host.addEventListener('touchend', onEnd, { passive: false })
    host.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      host.removeEventListener('touchstart', onStart)
      host.removeEventListener('touchmove', onMove)
      host.removeEventListener('touchend', onEnd)
      host.removeEventListener('touchcancel', onCancel)
    }
  }, [host, editor])

  // 打てなくなったら閉じる（閲覧に切り替えた・権限が外れた）。
  useEffect(
    () =>
      editor.on('change', () => {
        if (!editor.isEditable()) setTapped(null)
      }),
    [editor],
  )

  const close = (toEditor: boolean) => {
    backToEditor.current = toEditor
    setTapped(null)
  }

  const safe = tapped !== null && isSafeUrl(tapped.href)
  // 文書の中の場所（#…）は、同じタブで飛ぶ（新しいタブで同じ文書を開かない）。
  const inDoc = tapped?.href.startsWith('#') ?? false

  return (
    <Popover
      open={tapped !== null}
      onOpenChange={(open) => {
        // 外を押した・Esc（Esc の戻し先は onEscapeKeyDown が決める）。
        if (!open) setTapped(null)
      }}
    >
      <PopoverAnchor virtualRef={anchor as React.RefObject<HTMLAnchorElement>} />
      {tapped ? (
        <PopoverContent
          side="bottom"
          align="start"
          collisionPadding={8}
          aria-label={t('toolbar.link.title')}
          data-testid="link-tap"
          className={editing ? 'w-80 max-w-[calc(100vw-1rem)]' : 'w-auto max-w-[calc(100vw-1rem)] p-2'}
          onEscapeKeyDown={() => {
            backToEditor.current = tapped.wasFocused
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const back = backToEditor.current
            backToEditor.current = false
            if (back) editor.focus()
          }}
          onKeyDown={(event) => {
            // 字のキー（修飾なし）: 閉じて本文へ。焦点をキーを押している間に移すので、その字は本文に入る。
            if (editing || event.nativeEvent.isComposing) return
            if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== ' ') {
              setTapped(null)
              editor.focus()
            }
          }}
        >
          {editing ? (
            <LinkForm editor={editor} onDone={() => close(true)} onCancel={() => close(tapped.wasFocused)} />
          ) : (
            <div className="flex min-w-0 items-center gap-1">
              <span
                className="min-w-0 max-w-48 truncate px-2 text-small text-(--color-text-sub)"
                title={tapped.href}
                data-user-text=""
              >
                {shortHref(tapped.href)}
              </span>
              {safe ? (
                <Button asChild size="sm" className="rounded-full">
                  <a
                    href={tapped.href}
                    target={inDoc ? undefined : '_blank'}
                    rel={inDoc ? undefined : 'noopener noreferrer'}
                    data-testid="link-tap-open"
                    onClick={() => close(false)}
                  >
                    <ExternalLink aria-hidden="true" />
                    {t('toolbar.link.open')}
                  </a>
                </Button>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="rounded-full"
                data-testid="link-tap-edit"
                onClick={() => {
                  // 押したリンクの範囲を選んでから、リンクの窓の中身を出す（焦点は窓の欄へ。ここで初めてキーボードが出る）。
                  if (!editor.selectElement(tapped.link)) {
                    close(false)
                    return
                  }
                  setEditing(true)
                }}
              >
                <Pencil aria-hidden="true" />
                {t('toolbar.link.edit')}
              </Button>
            </div>
          )}
        </PopoverContent>
      ) : null}
    </Popover>
  )
}
