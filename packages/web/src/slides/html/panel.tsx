// HTML のスライドの調整の板（TJ-4。SPEC_slides_ext_v03 の 4.1・4.2）。覆い（overlay.tsx）が、使う側の置き場へ出す。
//
// - 名前、ぱんくず（「スライド」› 祖先 … › 選んだ要素。押すとその要素を選ぶ）、`anch` の注意、できない時の文。
// - X・Y・幅・高さの数字の欄（スライドの座標で、見えている箱）。Enter か、欄から出た時に1回書く。
// - スライドへの揃え（6つ）、「文字を直す」、要素の一覧（深さで字下げ。押すと選ぶ）。
// - 置き場はソースの欄の上。幅 1100px 未満では、スライドの下に流れる（仕様の「下から出す板」の代わり）。
import type { ElBox } from '@app/content/slide/protocol'
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Info,
  PencilLine,
} from 'lucide-react'
import { type ComponentType, type ReactNode, useId, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { type Align, ALIGNS, alignRect, type CannotReason, type Rect } from './adjust'
import { NumberField } from './fields'
import type { Notice } from './overlay'

type Field = 'x' | 'y' | 'w' | 'h'
const FIELDS: readonly Field[] = ['x', 'y', 'w', 'h']

const ALIGN_ICON: Record<Align, ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>> = {
  left: AlignStartVertical,
  center: AlignCenterVertical,
  right: AlignEndVertical,
  top: AlignStartHorizontal,
  middle: AlignCenterHorizontal,
  bottom: AlignEndHorizontal,
}
const ALIGN_KEY = {
  left: 'slides.html.adjust.alignLeft',
  center: 'slides.html.adjust.alignCenter',
  right: 'slides.html.adjust.alignRight',
  top: 'slides.html.adjust.alignTop',
  middle: 'slides.html.adjust.alignMiddle',
  bottom: 'slides.html.adjust.alignBottom',
} as const

export interface AdjustPanelProps {
  items: ElBox[]
  /** 選べる要素（印の順）。 */
  selectable: ElBox[]
  box: ElBox | null
  /** 今の箱（動かしている間は行き先）。 */
  rect: Rect | null
  nameOf(el: number): string
  cannot: CannotReason | null
  notice: Notice
  /** 知らせの文（`cannot` 以外。板の中にも出す）。 */
  noticeSaid?: string | null
  onSelect(el: number | null): void
  onField(field: Field, value: number): void
  onAlign(target: (r: Rect) => Rect): void
  onEditText(): void
  /** その2の操作（TJ-5。panel-more.tsx）。選んだ要素がある時だけ。 */
  more?: ReactNode
}

const round1 = (n: number) => Math.round(n * 10) / 10

export function AdjustPanel({
  items,
  selectable,
  box,
  rect,
  nameOf,
  cannot,
  notice,
  noticeSaid,
  onSelect,
  onField,
  onAlign,
  onEditText,
  more,
}: AdjustPanelProps) {
  const byEl = useMemo(() => new Map(items.map((b) => [b.el, b])), [items])
  const fieldId = useId()
  const canSelect = useMemo(() => new Set(selectable.map((b) => b.el)), [selectable])
  const depth = useMemo(() => {
    const out = new Map<number, number>()
    for (const b of selectable) {
      let d = 0
      let up = b.up
      while (up !== null && d < 64) {
        d += 1
        up = byEl.get(up)?.up ?? null
      }
      out.set(b.el, d)
    }
    return out
  }, [selectable, byEl])
  const path = useMemo(() => {
    const out: ElBox[] = []
    let up = box?.up ?? null
    while (up !== null && out.length < 64) {
      const b = byEl.get(up)
      if (!b) break
      out.unshift(b)
      up = b.up
    }
    return out
  }, [box, byEl])

  /** 打った値を書く。数でなければ false（欄は今の値に戻す）。 */
  const commitField = (field: Field, raw: string): boolean => {
    const v = Number(raw)
    if (!rect || raw.trim() === '' || !Number.isFinite(v)) return false
    if (round1(v) !== round1(rect[field])) onField(field, v)
    return true
  }

  const disabled = !box || cannot !== null

  return (
    <section className="slide-adjust-panel" aria-label={t('slides.html.adjust.panel')} data-testid="slide-adjust-panel">
      <h2 className="text-small font-semibold">{t('slides.html.adjust.panel')}</h2>
      <nav aria-label={t('slides.html.adjust.crumbs')}>
        <ol className="flex flex-wrap items-center gap-1 text-caption">
          <li>
            <button
              type="button"
              className="slide-adjust-crumb"
              onClick={() => onSelect(null)}
              aria-current={box ? undefined : 'true'}
            >
              {t('slides.html.adjust.slide')}
            </button>
          </li>
          {path.map((b) => (
            <li key={b.el} className="flex items-center gap-1">
              <span aria-hidden="true">›</span>
              {canSelect.has(b.el) ? (
                <button type="button" className="slide-adjust-crumb" onClick={() => onSelect(b.el)}>
                  {nameOf(b.el)}
                </button>
              ) : (
                // 選べない祖先（印が重なる・インラインなど）は、場所を見せるだけ。
                <span className="slide-adjust-crumb text-muted-foreground">{nameOf(b.el)}</span>
              )}
            </li>
          ))}
          {box ? (
            <li className="flex min-w-0 items-center gap-1">
              <span aria-hidden="true">›</span>
              <span
                className="slide-adjust-crumb truncate font-semibold"
                aria-current="true"
                data-testid="slide-adjust-current"
              >
                {nameOf(box.el)}
              </span>
            </li>
          ) : null}
        </ol>
      </nav>
      {!box ? <p className="text-small text-muted-foreground">{t('slides.html.adjust.none')}</p> : null}
      {box && cannot !== null ? (
        <p className="slide-adjust-hint" data-testid="slide-adjust-panel-cannot">
          <Info aria-hidden="true" className="size-4 shrink-0" />
          {t('slides.html.adjust.cannot')}
        </p>
      ) : null}
      {box && cannot === null && box.anch ? (
        <p className="slide-adjust-hint" data-testid="slide-adjust-anch">
          <Info aria-hidden="true" className="size-4 shrink-0" />
          {t('slides.html.adjust.anch')}
        </p>
      ) : null}
      {notice && notice.kind !== 'cannot' ? (
        <p className="slide-adjust-hint" data-testid="slide-adjust-panel-note">
          <Info aria-hidden="true" className="size-4 shrink-0" />
          {noticeSaid ?? t('slides.html.adjust.others')}
        </p>
      ) : null}
      {/* 位置と大きさはドラッグで決めるのが主。数字の欄は畳んでおく（ドラッグできない人の道として残す。WCAG 2.5.7）。 */}
      <details className="slide-adjust-list" data-testid="slide-adjust-numbers">
        <summary className="text-caption font-semibold">{t('slides.html.adjust.numbers')}</summary>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {FIELDS.map((f) => (
            <div key={f} className="grid gap-1 text-caption text-muted-foreground">
              <label htmlFor={`${fieldId}-${f}`}>{t(`slides.html.adjust.${f}`)}</label>
              <NumberField
                // 欄は要素ごとに1つ（値が変わっても作り直さない: 焦点と、打っている途中の値を失わない）。
                key={`${box?.el ?? 'none'}:${f}`}
                value={rect ? round1(rect[f]) : null}
                disabled={disabled}
                id={`${fieldId}-${f}`}
                testId={`slide-adjust-${f}`}
                onCommit={(raw) => commitField(f, raw)}
              />
            </div>
          ))}
        </div>
      </details>
      <fieldset className="grid gap-1" disabled={disabled}>
        <legend className="text-caption text-muted-foreground">{t('slides.html.adjust.align')}</legend>
        <div className="flex flex-wrap gap-1">
          {ALIGNS.map((a) => {
            const Icon = ALIGN_ICON[a]
            return (
              <Button
                key={a}
                size="icon"
                variant="outline"
                aria-label={t(ALIGN_KEY[a])}
                title={t(ALIGN_KEY[a])}
                data-testid={`slide-adjust-align-${a}`}
                onClick={() => onAlign((r) => alignRect(r, a))}
              >
                <Icon aria-hidden="true" className="size-4" />
              </Button>
            )
          })}
        </div>
      </fieldset>
      {box?.txt ? (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={onEditText}
          data-testid="slide-adjust-edit-text"
        >
          <PencilLine aria-hidden="true" />
          {t('slides.html.adjust.editText')}
        </Button>
      ) : null}
      {box ? more : null}
      <details className="slide-adjust-list">
        <summary className="text-caption font-semibold">{t('slides.html.adjust.list')}</summary>
        <ul className="slide-adjust-items grid gap-0.5" data-testid="slide-adjust-list">
          {selectable.map((b) => (
            <li key={b.el}>
              <button
                type="button"
                className={cn('slide-adjust-item', b.el === box?.el && 'font-semibold')}
                style={{
                  paddingInlineStart: `calc(var(--space-2) + ${Math.min(depth.get(b.el) ?? 0, 8)} * var(--space-3))`,
                }}
                aria-current={b.el === box?.el ? 'true' : undefined}
                onClick={() => onSelect(b.el)}
              >
                <span className="truncate">{nameOf(b.el)}</span>
              </button>
            </li>
          ))}
        </ul>
      </details>
    </section>
  )
}
