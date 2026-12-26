// 調整の板の、その2の操作（TJ-5。SPEC_slides_ext_v03 の 4.3〜4.5・5.2・7.3）。panel.tsx の下に並ぶ。
//
// - 色（文字の色・地の色・線の色）: テーマの5色の見本（先に並べる）と `#rrggbb` の欄。
// - 文字の大きさ（直に文字を持つ要素だけ）、順（前へ・後ろへ・一番前・一番後ろ）、複製・消す。
// - 「…の指定を消す」4つ（インラインに無ければ押せない。「元に戻す」とは言わない。4.5）。
// - グラフの「数字を直す」欄、画像の「代わりの文字」欄（1,000 字まで）。
// 押せるかは要素ごとに決める（4.3）。動かせない（`cannot`）要素でも、色や順は直せる。
import type { ElBox } from '@app/content/slide/protocol'
import type { ThemeColors } from '@app/slides'
import {
  BringToFront,
  Check,
  ChevronDown,
  ChevronUp,
  CopyPlus,
  Eraser,
  SendToBack,
  Trash2,
} from 'lucide-react'
import { type ComponentType, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { formatNumber } from '@/i18n/format'
import { cn } from '@/lib/utils'
import { NumberField, TextField } from './fields'
import {
  CLEAR_KINDS,
  COLOR_PROPS,
  type ClearKind,
  type ColorProp,
  canArrange,
  canColor,
  canFontSize,
  clearChange,
  colorValue,
  decodeAttr,
  ORDER_MOVES,
  type OrderMove,
  type TagState,
  THEME_COLORS,
  type ThemeColor,
  themeColorValue,
} from './ops'

/** 代わりの文字の上限（5.2・ATTR_OK）。 */
export const ALT_MAX = 1000

const COLOR_KEY = {
  color: 'slides.html.adjust.colorText',
  'background-color': 'slides.html.adjust.colorBg',
  'border-color': 'slides.html.adjust.colorBorder',
} as const
const THEME_KEY = {
  bg: 'slides.html.adjust.theme.bg',
  text: 'slides.html.adjust.theme.text',
  muted: 'slides.html.adjust.theme.muted',
  accent: 'slides.html.adjust.theme.accent',
  'on-accent': 'slides.html.adjust.theme.onAccent',
} as const
const THEME_FILL: Record<ThemeColor, keyof ThemeColors> = {
  bg: 'bg',
  text: 'text',
  muted: 'muted',
  accent: 'accent',
  'on-accent': 'onAccent',
}
const ORDER_KEY = {
  forward: 'slides.html.adjust.orderForward',
  backward: 'slides.html.adjust.orderBackward',
  front: 'slides.html.adjust.orderFront',
  back: 'slides.html.adjust.orderBack',
} as const
const ORDER_ICON: Record<OrderMove, ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>> = {
  forward: ChevronUp,
  backward: ChevronDown,
  front: BringToFront,
  back: SendToBack,
}
const ORDER_SHORTCUT: Partial<Record<OrderMove, string>> = {
  forward: 'Control+BracketRight Meta+BracketRight',
  backward: 'Control+BracketLeft Meta+BracketLeft',
}
export const CLEAR_KEY = {
  move: 'slides.html.adjust.clearMove',
  size: 'slides.html.adjust.clearSize',
  look: 'slides.html.adjust.clearLook',
  order: 'slides.html.adjust.clearOrder',
} as const

export interface AdjustMoreProps {
  box: ElBox
  /** 開きタグの名前（ソースから。`img`・`bp-chart` など）。 */
  tagName: string
  /** 今のインラインの値（読めなければ null）。 */
  state: TagState | null
  /** グラフの今の文（グラフで、閉じている時だけ）。 */
  chartText: string | null
  /** デッキのテーマの色（見本を塗る）。 */
  colors: ThemeColors | null
  onColor(prop: ColorProp, value: string): void
  /** 書けなければ false。 */
  onFontSize(px: number): boolean
  onOrder(move: OrderMove): void
  onDuplicate(): void
  onRemove(): void
  onClear(kind: ClearKind): void
  /** 書けなければ false。 */
  onChartText(text: string): boolean
  onAlt(text: string): void
}

const round1 = (n: number) => Math.round(n * 10) / 10

export function AdjustMore({
  box,
  tagName,
  state,
  chartText,
  colors,
  onColor,
  onFontSize,
  onOrder,
  onDuplicate,
  onRemove,
  onClear,
  onChartText,
  onAlt,
}: AdjustMoreProps) {
  const id = useId()
  const styleOk = state !== null && state.decls !== null
  const color = canColor(box, tagName) && styleOk
  const fontSize = canFontSize(box, tagName) && styleOk
  const arrange = canArrange(box)
  const decls = state?.decls ?? {}
  const px = /^(\d+(?:\.\d+)?)px$/.exec(decls['font-size'] ?? '')
  const fsValue = px ? Number(px[1]) : box.fs > 0 ? round1(box.fs) : null

  return (
    <>
      {color ? (
        <fieldset className="grid gap-2" data-testid="slide-adjust-colors">
          <legend className="text-caption text-muted-foreground">{t('slides.html.adjust.color')}</legend>
          {COLOR_PROPS.map((prop) => (
            <ColorRow
              key={prop}
              id={`${id}-${prop}`}
              prop={prop}
              current={decls[prop] ?? null}
              colors={colors}
              onColor={(v) => onColor(prop, v)}
            />
          ))}
        </fieldset>
      ) : null}
      {fontSize ? (
        <div className="grid gap-1 text-caption text-muted-foreground">
          <label htmlFor={`${id}-fs`}>{t('slides.html.adjust.fontSize')}</label>
          <NumberField
            key={`${box.el}:fs`}
            id={`${id}-fs`}
            value={fsValue}
            disabled={false}
            testId="slide-adjust-font-size"
            onCommit={(raw) => {
              const v = Number(raw)
              if (raw.trim() === '' || !Number.isFinite(v)) return false
              if (fsValue !== null && round1(v) === round1(fsValue)) return true
              return onFontSize(v)
            }}
          />
        </div>
      ) : null}
      {arrange ? (
        <fieldset className="grid gap-1">
          <legend className="text-caption text-muted-foreground">{t('slides.html.adjust.order')}</legend>
          <div className="flex flex-wrap gap-1">
            {ORDER_MOVES.map((m) => {
              const Icon = ORDER_ICON[m]
              return (
                <Button
                  key={m}
                  size="icon"
                  variant="outline"
                  aria-label={t(ORDER_KEY[m])}
                  title={t(ORDER_KEY[m])}
                  aria-keyshortcuts={ORDER_SHORTCUT[m]}
                  data-testid={`slide-adjust-order-${m}`}
                  onClick={() => onOrder(m)}
                >
                  <Icon aria-hidden="true" className="size-4" />
                </Button>
              )
            })}
          </div>
        </fieldset>
      ) : null}
      {arrange ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={onDuplicate}
            aria-keyshortcuts="Control+D Meta+D"
            data-testid="slide-adjust-duplicate"
          >
            <CopyPlus aria-hidden="true" />
            {t('slides.html.adjust.duplicate')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={onRemove}
            aria-keyshortcuts="Delete Backspace"
            data-testid="slide-adjust-remove"
          >
            <Trash2 aria-hidden="true" />
            {t('slides.html.adjust.remove')}
          </Button>
        </div>
      ) : null}
      {state ? (
        <fieldset className="grid gap-1">
          <legend className="text-caption text-muted-foreground">{t('slides.html.adjust.clear')}</legend>
          <div className="flex flex-wrap gap-1">
            {CLEAR_KINDS.map((k) => (
              <Button
                key={k}
                size="sm"
                variant="outline"
                disabled={clearChange(k, state) === null}
                onClick={() => onClear(k)}
                data-testid={`slide-adjust-clear-${k}`}
              >
                <Eraser aria-hidden="true" />
                {t(CLEAR_KEY[k])}
              </Button>
            ))}
          </div>
        </fieldset>
      ) : null}
      {tagName === 'bp-chart' && chartText !== null ? (
        <ChartField key={box.el} id={`${id}-chart`} text={chartText} onWrite={onChartText} />
      ) : null}
      {tagName === 'img' && state ? (
        <div className="grid gap-1 text-caption text-muted-foreground">
          <label htmlFor={`${id}-alt`}>{t('slides.html.adjust.alt')}</label>
          <TextField
            key={`${box.el}:alt`}
            id={`${id}-alt`}
            multiline
            maxLength={ALT_MAX}
            value={decodeAttr(state.alt ?? '')}
            disabled={false}
            testId="slide-adjust-alt"
            onCommit={(raw) => {
              if (raw === decodeAttr(state.alt ?? '')) return true
              onAlt(raw.slice(0, ALT_MAX))
              return true
            }}
          />
          <p>{t('slides.html.adjust.altHint', { max: formatNumber(ALT_MAX) })}</p>
        </div>
      ) : null}
    </>
  )
}

function ColorRow({
  id,
  prop,
  current,
  colors,
  onColor,
}: {
  id: string
  prop: ColorProp
  current: string | null
  colors: ThemeColors | null
  onColor(value: string): void
}) {
  const label = t(COLOR_KEY[prop])
  const hex = current && /^#[0-9a-f]{6}$/i.test(current) ? current.toLowerCase() : ''
  return (
    <div className="grid gap-1" data-testid={`slide-adjust-color-${prop}`}>
      <span className="text-caption text-muted-foreground" id={`${id}-label`}>
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1">
        {/* biome-ignore lint/a11y/useSemanticElements: 見本のボタンの組（fieldset は外にある） */}
        <div role="group" aria-labelledby={`${id}-label`} className="flex gap-1">
          {THEME_COLORS.map((c) => {
            const value = themeColorValue(c)
            const pressed = current === value
            const name = t(THEME_KEY[c])
            return (
              <button
                key={c}
                type="button"
                className={cn('slide-adjust-swatch', pressed && 'slide-adjust-swatch-on')}
                aria-pressed={pressed}
                aria-label={t('slides.html.adjust.themeColor', { prop: label, name })}
                title={name}
                data-testid={`slide-adjust-swatch-${prop}-${c}`}
                onClick={() => onColor(value)}
              >
                <span
                  aria-hidden="true"
                  className="slide-adjust-swatch-fill"
                  style={colors ? { background: colors[THEME_FILL[c]] } : undefined}
                />
                {pressed ? <Check aria-hidden="true" className="slide-adjust-swatch-check" /> : null}
              </button>
            )
          })}
        </div>
        <TextField
          id={`${id}-hex`}
          value={hex}
          disabled={false}
          placeholder="#rrggbb"
          className="slide-adjust-hex"
          testId={`slide-adjust-hex-${prop}`}
          onCommit={(raw) => {
            if (raw.trim() === '') return false
            const v = colorValue(raw)
            if (v === null) return false
            if (v !== hex) onColor(v)
            return true
          }}
        />
        <label className="sr-only" htmlFor={`${id}-hex`}>
          {t('slides.html.adjust.colorHex', { prop: label })}
        </label>
      </div>
    </div>
  )
}

/** グラフの「数字を直す」欄。押した時だけ書く（打っている途中の文は書かない。7.3）。 */
function ChartField({ id, text, onWrite }: { id: string; text: string; onWrite(text: string): boolean }) {
  const [value, setValue] = useState(text)
  const [dirty, setDirty] = useState(false)
  const [bad, setBad] = useState(false)
  useEffect(() => {
    if (!dirty) setValue(text)
  }, [text, dirty])
  return (
    <div className="grid gap-1 text-caption text-muted-foreground" data-testid="slide-adjust-chart">
      <label htmlFor={id}>{t('slides.html.adjust.chart')}</label>
      <textarea
        id={id}
        value={value}
        rows={6}
        spellCheck={false}
        className="slide-adjust-input slide-adjust-textarea font-mono"
        aria-describedby={`${id}-hint`}
        aria-invalid={bad || undefined}
        data-testid="slide-adjust-chart-text"
        onChange={(e) => {
          setValue(e.currentTarget.value)
          setDirty(true)
          setBad(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            write()
          }
        }}
      />
      <p id={`${id}-hint`}>{bad ? t('slides.html.adjust.chartBad') : t('slides.html.adjust.chartHint')}</p>
      <Button
        size="sm"
        variant="outline"
        className="justify-self-start"
        disabled={!dirty}
        data-testid="slide-adjust-chart-write"
        onClick={write}
      >
        <Check aria-hidden="true" />
        {t('slides.html.adjust.chartWrite')}
      </Button>
    </div>
  )

  function write() {
    if (onWrite(value)) {
      setDirty(false)
      setBad(false)
    } else setBad(true)
  }
}
