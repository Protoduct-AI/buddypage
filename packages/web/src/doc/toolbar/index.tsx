// 文書の道具の帯（上）と、文字を選ぶと出る浮く帯（T2a-6。SPEC v05 3章 T2a-6 の行、5章。SPEC v04 4.2）。
//
// - 帯は、打てる人にだけ出す（閲覧・コメントの人、「閲覧する」を選んだ人、大きい文書で「編集する」を押す前は出さない）。
//   ただし、コメントを書ける人（`onComment` がある）が打てないときも、文字を選ぶと「コメント」だけの浮く帯を出す（T2a-8）。
// - 選んだ文字へのコメント（T2a-8）: 浮く帯の「コメント」か、本文で Ctrl/⌘+Alt+M。右の欄に下書きが出る。
// - 操作は全部 `@app/editor` の操作（run・can・isActive）を通す。リンクの決まりと入れ子の上限は、エディターが守る
//   （上限で通さなかった操作は、理由を知らせる）。
// - キーボード: 本文から Alt+F10 で帯へ（文字を選んでいれば浮く帯、でなければ上の帯）。帯の中は左右の矢印・Home・End。
//   Esc で本文へ。本文で Ctrl/⌘+K でリンクの窓。浮く帯は、本文で Esc を押すと、選び直すまで隠れる。
// - 上の帯は、既定で閉じる（PC もスマホも。2026-12-06）。外枠の上の帯の「書式」のボタンで開け閉めし、この端末で覚える
//   （lib/format-bar.ts）。閉じていても、本文の近道（⌘B など）と `/`・Markdown の入力の決まりは効く（帯を描かないだけ）。
//   閉じているときに Alt+F10（帯へ）か、選ばずに Ctrl/⌘+K（上の帯のリンクの窓）を押したら、帯を開いてから移る。
// - 絵だけのボタンには名前（読み上げと、乗せたときの名前）。`showLabels` で文字も出せる（既定は絵だけ。SPEC v05 5章）。
import type { DocEditor } from '@app/editor/browser'
import { MAX_DEPTH } from '@app/editor'
import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { toast } from 'sonner'
import { t } from '@/i18n'
import { FORMAT_BAR_ID, setFormatBarOpen, useFormatBarHost, useFormatBarOpen } from '@/lib/format-bar'
import { isSingleKey } from '@/lib/single-keys'
import { canLink } from './link-popover'
import { useEditorTick } from './parts'
import { useRoving } from './roving'
import { SelectionToolbar } from './selection-toolbar'
import { TopToolbar } from './top-toolbar'

export interface DocToolsProps {
  editor: DocEditor | null
  /** エディターを置いた要素（本文のキーを聞くため）。 */
  host: HTMLElement | null
  /** 打てるか。false なら帯を出さない。 */
  editable: boolean
  /** 上の帯を置く場所（文書の画面の上。無ければ、この場所に描く）。 */
  slot?: HTMLElement | null
  /** ボタンの横に名前の文字も出す（設定。既定は絵だけ）。 */
  showLabels?: boolean
  /** 選んだ文字にコメントを書き始める（コメントを書ける人だけ。T2a-8）。無ければ、浮く帯にコメントを出さない。 */
  onComment?: () => void
  /**
   * 1文字のキー `C` でコメントを書き始められるか（役割が読むだけの人＝見る人・コメントの人だけ。T2b-4）。編集の人は、
   * 打てるようになる前の一瞬やつなぎ直しの間も、c は字のつもりで打つので受けない（レビュー1）。
   */
  commentKey?: boolean
  /** 画像を選ぶ窓を開く（T2a-7。上げられるときだけ）。無ければ、帯に画像を出さない。 */
  onImage?: () => void
  /** 画像の一覧（取り消し）を開く（T2b-5。上げられるときだけ）。 */
  onImages?: () => void
  /** 画像をいくつか選んで、横並びで入れる（TE-3。上げられるときだけ）。 */
  onImageRow?: () => void
}

type LinkFrom = 'top' | 'bubble' | null

const MOVES_SELECTION = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])

/** Esc で隠した浮く帯を、このキーで戻すか（修飾のキーだけ・Esc・選んだ所を変えない Ctrl/⌘ つきのキーでは戻さない）。 */
export function bringsBubbleBack(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey'>): boolean {
  if (['Escape', 'Alt', 'Shift', 'Control', 'Meta'].includes(event.key)) return false
  if (event.ctrlKey || event.metaKey) return MOVES_SELECTION.has(event.key) || event.key.toLowerCase() === 'a'
  return true
}

export function DocTools({
  editor,
  host,
  editable,
  slot,
  showLabels = false,
  onComment,
  commentKey = false,
  onImage,
  onImages,
  onImageRow,
}: DocToolsProps) {
  if (!editor || (!editable && !onComment)) return null
  return (
    <Tools
      editor={editor}
      host={host}
      slot={slot ?? null}
      showLabels={showLabels}
      editable={editable}
      onComment={onComment}
      commentKey={commentKey}
      onImage={onImage}
      onImages={onImages}
      onImageRow={onImageRow}
    />
  )
}

function Tools({
  editor,
  host,
  slot,
  showLabels,
  editable,
  onComment,
  commentKey,
  onImage,
  onImages,
  onImageRow,
}: {
  editor: DocEditor
  host: HTMLElement | null
  slot: HTMLElement | null
  showLabels: boolean
  editable: boolean
  onComment?: () => void
  commentKey: boolean
  onImage?: () => void
  onImages?: () => void
  onImageRow?: () => void
}) {
  const tick = useEditorTick(editor)
  const topRef = useRef<HTMLDivElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const hintId = useId()
  const [link, setLink] = useState<{ from: LinkFrom; byKey: boolean }>({ from: null, byKey: false })
  const [dismissed, setDismissed] = useState(false)
  // 代替の文字の窓（T2b-5）。開いている間は、焦点が窓の中（本文の外）でも浮く帯を消さない。
  const [altOpen, setAltOpen] = useState(false)
  // キャプションの窓と並びのメニュー（TE-3）。代替の文字の窓と同じく、開いている間は浮く帯を消さない。
  const [captionOpen, setCaptionOpen] = useState(false)
  const [rowOpen, setRowOpen] = useState(false)
  // 囲みのメニュー（TE-3）。囲みの頭を押したときにも開く。
  const [calloutOpen, setCalloutOpen] = useState(false)
  // 焦点が本文か浮く帯の中にあるか（焦点が移り終わってから測る。本文から帯へ Tab で移る間に帯を消さない）。
  const [focusWithin, setFocusWithin] = useState(false)
  // 今のエディターの選びで、すぐ描き直す（本文で選んだ直後の Tab。TF-4）。
  const [, redraw] = useReducer((n: number) => n + 1, 0)

  const barOpen = useFormatBarOpen()
  useFormatBarHost(editable)
  /** 閉じた上の帯を、すぐ描いて開く（Alt+F10・Ctrl/⌘+K で帯の中へ移る前）。 */
  const openBarNow = useCallback(() => {
    if (barOpen) return
    flushSync(() => setFormatBarOpen(true))
  }, [barOpen])

  const toEditor = useCallback(() => editor.focus(), [editor])
  const topRoving = useRoving(topRef, toEditor)
  const bubbleRoving = useRoving(bubbleRef, toEditor)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const measure = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const active = document.activeElement
        setFocusWithin(Boolean(active && (host?.contains(active) || bubbleRef.current?.contains(active))))
      }, 0)
    }
    measure()
    document.addEventListener('focusin', measure)
    document.addEventListener('focusout', measure)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('focusin', measure)
      document.removeEventListener('focusout', measure)
    }
  }, [host])

  // Esc で隠した浮く帯は、その人が本文でキーを押すか、押して選び直したら戻す。選んだ所の出来事では戻さない
  // （ほかの人が打つと、選んだ所の位置がずれ、ブラウザーが選び直す取引も来て、区別できないため。T2a-6 のレビュー）。
  // Ctrl/⌘ つきのキーは、選んだ所を動かすもの（矢印・Home・End・PageUp・PageDown・全部を選ぶ A）でだけ戻す
  // （写す C などで戻さない。波2の小さな直し）。
  useEffect(() => {
    if (!host || !dismissed) return
    const back = (event: Event) => {
      if (event instanceof KeyboardEvent && !bringsBubbleBack(event)) return
      setDismissed(false)
    }
    host.addEventListener('keydown', back)
    host.addEventListener('pointerdown', back)
    return () => {
      host.removeEventListener('keydown', back)
      host.removeEventListener('pointerdown', back)
    }
  }, [host, dismissed])

  // 入れ子の上限で通さなかった操作（帯の操作も、本文の Tab も）の理由を出す。
  useEffect(
    () => editor.on('tooDeep', () => toast(t('toolbar.tooDeep', { max: MAX_DEPTH }), { id: 'doc-too-deep' })),
    [editor],
  )

  // 囲みの頭を押した（TE-3）: 道具の帯の「囲み」のメニューを開く。
  useEffect(() => editor.on('calloutMenu', () => setCalloutOpen(true)), [editor])

  const hasSelection = editor.hasSelection()
  // 選びが外れたら、代替の文字・キャプションの窓と並びのメニューの印も外す（帯が消えた後に、焦点の外で帯を出し続けない）。
  useEffect(() => {
    if (hasSelection) return
    if (altOpen) setAltOpen(false)
    if (captionOpen) setCaptionOpen(false)
    if (rowOpen) setRowOpen(false)
  }, [hasSelection, altOpen, captionOpen, rowOpen])
  const imageWindow = altOpen || captionOpen || rowOpen
  const bubbleShown = hasSelection && !dismissed && (focusWithin || link.from === 'bubble' || imageWindow)

  // 本文のキー: Alt+F10（帯へ）、Ctrl/⌘+K（リンク）、Esc（浮く帯を隠す）。
  useEffect(() => {
    if (!host) return
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || editor.isComposing()) return
      if (event.altKey && event.key === 'F10') {
        event.preventDefault()
        if (bubbleShown && bubbleRoving.focusCurrent()) return
        if (!editable) return
        openBarNow()
        topRoving.focusCurrent()
        return
      }
      // Ctrl/⌘+Alt+M: 選んだ文字にコメント（T2a-8）。Alt で字が変わる配列があるので、キーの位置（code）で見る。
      if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && event.code === 'KeyM') {
        if (!onComment || !editor.hasSelection()) return
        event.preventDefault()
        onComment()
        return
      }
      if (!editable) {
        // 読むだけの欄で選んだ直後の Tab（TF-4）: 浮く帯は、エディターの選びが変わった後の描き直しで出るので、選んですぐ
        // Tab を押すと、帯がまだ無く、焦点が本文の外へ出て、帯も出ないままになっていた（重い時ほど起きる）。帯がまだ
        // 描かれていなければ、ここで描き切って、帯の最初のボタンへ移す（描かれていれば、ふつうの Tab で帯に届く）。
        if (
          event.key === 'Tab' &&
          !event.shiftKey &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.defaultPrevented &&
          onComment &&
          !dismissed &&
          !bubbleRef.current &&
          editor.hasSelection()
        ) {
          flushSync(() => {
            setFocusWithin(true)
            redraw()
          })
          // 帯のボタンへ移せたときだけ、ブラウザーの Tab を止める（移せなければ、ふつうの Tab のまま）。
          if (bubbleRoving.focusCurrent()) event.preventDefault()
          return
        }
        // 読むだけの欄の `C`（1文字のキー。T2b-4。設定で切れる）: 選んだ文字にコメント。打てる欄では字を打つので効かない。
        if (commentKey && onComment && editor.hasSelection() && event.key.toLowerCase() === 'c' && isSingleKey(event)) {
          event.preventDefault()
          onComment()
          return
        }
        if (event.key === 'Escape' && bubbleShown) {
          event.preventDefault()
          setDismissed(true)
        }
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        // リンクを付けられない所（コードのかたまりの中など）では開かない（ボタンも押せない札）。
        if (!canLink(editor)) return
        setDismissed(false)
        const from = editor.hasSelection() ? 'bubble' : 'top'
        if (from === 'top') openBarNow()
        setLink({ from, byKey: true })
        return
      }
      if (event.key === 'Escape' && bubbleShown) {
        event.preventDefault()
        setDismissed(true)
      }
    }
    host.addEventListener('keydown', onKey)
    return () => host.removeEventListener('keydown', onKey)
  }, [host, editor, bubbleShown, bubbleRoving, topRoving, editable, onComment, commentKey, dismissed, openBarNow])

  const linkProps = (from: Exclude<LinkFrom, null>) => ({
    open: link.from === from,
    byKey: link.byKey,
    onOpenChange: (open: boolean) => setLink(open ? { from, byKey: false } : { from: null, byKey: false }),
  })

  // 浮く帯の上の限り: 上の帯の下（閉じていれば、帯を置く場所＝外枠の上の帯の下）。
  const topLimit = useCallback(() => (rowRef.current ?? slot)?.getBoundingClientRect().bottom ?? 0, [slot])

  const top = (
    <div
      ref={rowRef}
      id={FORMAT_BAR_ID}
      className="flex justify-center border-b border-(--color-line-div) bg-background px-4 pt-0.5 pb-2.5"
      data-testid="doc-toolrow"
    >
      <p id={hintId} className="sr-only">
        {t('toolbar.hint')}
      </p>
      <TopToolbar
        editor={editor}
        roving={topRoving}
        barRef={topRef}
        hintId={hintId}
        showLabels={showLabels}
        link={linkProps('top')}
        onImage={onImage}
        onImages={onImages}
        onImageRow={onImageRow}
        callout={{ open: calloutOpen, onOpenChange: setCalloutOpen }}
      />
    </div>
  )

  return (
    <>
      {editable && barOpen ? (slot ? createPortal(top, slot) : top) : null}
      {bubbleShown ? (
        <SelectionToolbar
          editor={editor}
          roving={bubbleRoving}
          barRef={bubbleRef}
          topLimit={topLimit}
          showLabels={showLabels}
          link={linkProps('bubble')}
          tick={tick}
          formatting={editable}
          onComment={onComment}
          alt={{ open: altOpen, onOpenChange: setAltOpen }}
          caption={{ open: captionOpen, onOpenChange: setCaptionOpen }}
          row={{ open: rowOpen, onOpenChange: setRowOpen }}
          onImage={onImage}
        />
      ) : null}
    </>
  )
}
