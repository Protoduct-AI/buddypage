// ページの道具の帯（上。TP-4）。文書の道具の帯の部品（ToolButton・区切り・矢印で動く形）を借りる。
//   形（HTML・React・SVG・Mermaid。直せる人だけ）｜ 見る・ソース・両方 ｜ 描き直す・自動で描き直す
// 読むだけの人にも出す（見方の切り替えと描き直しは、読むだけでも使う）。形は札として出す。
import type { PageFormat } from '@app/content/protocol'
import { PAGE_FORMATS } from '@app/shared'
import { Code2, Columns2, Eye, FileCode2, RefreshCw, Repeat } from 'lucide-react'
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
import { ToolButton, ToolSeparator } from '@/doc/toolbar/parts'
import { useRoving } from '@/doc/toolbar/roving'

export type PageMode = 'view' | 'source' | 'both'
export const PAGE_MODES: readonly PageMode[] = ['view', 'source', 'both']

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

const MODE_ICON = { view: Eye, source: Code2, both: Columns2 } as const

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
      className="flex min-w-0 flex-wrap items-center justify-center gap-0.5 rounded-(--radius-bar) border border-(--color-line-btn) bg-(--color-bg-sunken) p-1"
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
              showLabel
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
          className="flex h-(--size-ctl) items-center gap-1.5 px-3 text-small font-medium"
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
            className={m === 'both' ? 'max-md:hidden' : undefined}
          >
            <Icon aria-hidden="true" />
          </ToolButton>
        )
      })}
      <ToolSeparator />
      <ToolButton
        tool="redraw"
        label={stale ? t('page.redraw.stale') : t('page.redraw')}
        showLabel={showLabels || stale}
        onRun={props.onRedraw}
      >
        <RefreshCw aria-hidden="true" />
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
