// ページの道具の帯（上。TP-4）。文書の道具の帯の部品（ToolButton・区切り・矢印で動く形）を借りる。
//   形（HTML・React・SVG・Mermaid。直せる人だけ）｜ 見る・ソース ｜ 描き直す・自動で描き直す
// 「両方を並べる」は 2026-12-06 の本人の指示で外した（はじめはだれでも「見る」）。
// 読むだけの人にも出す（見方の切り替えと描き直しは、読むだけでも使う）。形は札として出す。
// 形と「ソースが変わりました」は大事でないので目立たせない（2026-12-14 本人）: 形は絵だけ（名前は乗せたときと読み上げ）、
// 古いことは描き直すの絵の小さな点で示す（名前は読み上げと乗せたときに「描き直す（ソースが変わりました）」）。
import type { PageFormat } from '@app/content/protocol'
import { PAGE_FORMATS } from '@app/shared'
import { Code2, Eye, FileCode2, RefreshCw, Repeat } from 'lucide-react'
import { useId, useRef } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { t } from '@/i18n'
import { barLook, ToolButton, ToolSeparator } from '@/doc/toolbar/parts'
import { useRoving } from '@/doc/toolbar/roving'

export type PageMode = 'view' | 'source'
export const PAGE_MODES: readonly PageMode[] = ['view', 'source']

export const formatName = (format: PageFormat) => t(`page.format.${format}`)

export interface PageToolbarProps {
  format: PageFormat
  canType: boolean
  onFormat(format: PageFormat): void
  mode: PageMode
  onMode(mode: PageMode): void
  auto: boolean
  onAuto(auto: boolean): void
  onRedraw(): void
  /** 描いている絵が、今のソースより古い（自動で描き直さないとき）。 */
  stale: boolean
  showLabels: boolean
  onEscape(): void
}

const MODE_ICON = { view: Eye, source: Code2 } as const

export function PageToolbar(props: PageToolbarProps) {
  const { format, canType, mode, auto, stale, showLabels } = props
  const barRef = useRef<HTMLDivElement>(null)
  const hintId = useId()
  const roving = useRoving(barRef, props.onEscape)

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={t('page.tools.label')}
      aria-orientation="horizontal"
      aria-describedby={hintId}
      data-testid="page-toolbar"
      onKeyDown={roving.onKeyDown}
      onFocus={roving.onFocus}
      className={barLook}
    >
      <p id={hintId} className="sr-only">
        {t('toolbar.hint')}
      </p>
      {canType ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <ToolButton
              tool="format"
              label={t('page.format.menu', { name: formatName(format) })}
              showLabel={showLabels}
              aria-haspopup="menu"
            >
              <FileCode2 aria-hidden="true" />
            </ToolButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-48 p-1.5">
            <DropdownMenuLabel>{t('page.format')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={format} onValueChange={(v) => props.onFormat(v as PageFormat)}>
              {PAGE_FORMATS.map((f) => (
                <DropdownMenuRadioItem key={f} value={f}>
                  {formatName(f)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span
          className="flex h-(--size-ctl) items-center gap-1.5 px-3 text-small text-(--color-text-muted)"
          data-testid="page-format"
        >
          <FileCode2 aria-hidden="true" className="size-4" />
          <span className="sr-only">{t('page.format')}: </span>
          {formatName(format)}
        </span>
      )}
      <ToolSeparator />
      {PAGE_MODES.map((m) => {
        const Icon = MODE_ICON[m]
        return (
          <ToolButton
            key={m}
            tool={`mode-${m}`}
            label={t(`page.mode.${m}`)}
            showLabel={showLabels}
            pressed={mode === m}
            onRun={() => props.onMode(m)}
          >
            <Icon aria-hidden="true" />
          </ToolButton>
        )
      })}
      <ToolSeparator />
      <ToolButton
        tool="redraw"
        label={stale ? t('page.redraw.stale') : t('page.redraw')}
        showLabel={showLabels}
        onRun={props.onRedraw}
        className="relative"
      >
        <RefreshCw aria-hidden="true" />
        {stale ? (
          <span
            aria-hidden="true"
            data-testid="page-stale-dot"
            className="pointer-events-none absolute top-1.5 right-1.5 size-1.5 rounded-full bg-(--color-text)"
          />
        ) : null}
      </ToolButton>
      <ToolButton
        tool="auto"
        label={t('page.auto')}
        showLabel={showLabels}
        pressed={auto}
        onRun={() => props.onAuto(!auto)}
      >
        <Repeat aria-hidden="true" />
      </ToolButton>
    </div>
  )
}
