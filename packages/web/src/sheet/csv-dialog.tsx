// CSV を取り込む窓（TS-6）。ファイルを選ぶか落とすと、新しいシートとして足す（sheet/csv.ts の importCsvFile）。
//
// - 「`=` で始まる値を式として取り込む」は既定で切ってある（V9: 式にするのは、人が選んだときだけ）。
// - 文字コードは UTF-8 だけ。Shift_JIS は最初の範囲に入れない（窓にそう書く。読めなければ、何も書かずに断る）。
// - キーボード: 窓は Radix の Dialog（焦点は窓の中、Esc で閉じる）。「ファイルを選ぶ」はふつうのボタン。取り込んでいる間は
//   閉じない。断ったときの理由は `role="alert"`、進みは `aria-live`。
import { FileUp } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { MAX_CELL_CHARS, MAX_COLS, MAX_CSV_BYTES, MAX_ROWS } from '@app/sheet'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getLocale, t } from '@/i18n'
import type { MessageKey } from '@/i18n'
import type { CsvImportOutcome, CsvImportProblem } from './csv'

export interface CsvImportDialogProps {
  open: boolean
  onOpenChange(open: boolean): void
  /** 取り込む（何も書かずに断るときは `ok: false`）。 */
  run(file: File, formulas: boolean): Promise<CsvImportOutcome>
  /** 取り込めた後（新しいシートへ移る）。 */
  onDone(outcome: Extract<CsvImportOutcome, { ok: true }>): void
  /** 閉じた後に焦点を戻す先。 */
  returnFocus?: () => HTMLElement | null
}

const MB = Math.round(MAX_CSV_BYTES / (1024 * 1024))

/** 断った理由を、人に見せる文にする。 */
export function csvProblemText(p: CsvImportProblem): string {
  const where = 'row' in p && p.row ? t('sheet.csv.where', { row: p.row, col: 'col' in p && p.col ? p.col : '-' }) : ''
  switch (p.code) {
    case 'formula':
      return t('sheet.csv.error.formula', { row: p.row, col: p.col })
    case 'too_large':
      return t('sheet.csv.error.too_large', { mb: MB })
    case 'too_many_rows':
    case 'too_many_cols':
    case 'cell_too_long':
    case 'too_many_cells':
    case 'too_many_sheets':
    case 'book_full':
      return `${t(`sheet.csv.error.${p.code}` as MessageKey, { n: (p.limit ?? 0).toLocaleString(getLocale()) })}${where}`
    default:
      return `${t(`sheet.csv.error.${p.code}` as MessageKey)}${where}`
  }
}

export function CsvImportDialog({ open, onOpenChange, run, onDone, returnFocus }: CsvImportDialogProps) {
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [formulas, setFormulas] = useState(false)
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const checkId = useId()
  const helpId = useId()

  async function start(file: File | undefined) {
    if (!file || working) return
    setWorking(true)
    setProblem(null)
    try {
      const outcome = await run(file, formulas)
      if (outcome.ok) {
        onOpenChange(false)
        onDone(outcome)
      } else setProblem(csvProblemText(outcome.problem))
    } catch {
      setProblem(t('sheet.csv.error.read_failed'))
    } finally {
      setWorking(false)
      if (input.current) input.current.value = ''
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && working) return
        if (!next) {
          setProblem(null)
          setFormulas(false)
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        className="gap-5 sm:max-w-xl"
        showCloseButton={!working}
        data-testid="sheet-csv-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus?.()?.focus()
        }}
      >
        <div className="grid gap-2 pr-10">
          <DialogTitle className="text-h3">{t('sheet.csv.import.title')}</DialogTitle>
          <DialogDescription className="text-(--color-text-sub)">
            {t('sheet.csv.import.desc', {
              mb: MB,
              rows: MAX_ROWS.toLocaleString(getLocale()),
              cols: MAX_COLS,
              chars: MAX_CELL_CHARS.toLocaleString(getLocale()),
            })}
          </DialogDescription>
        </div>
        <div
          data-testid="sheet-csv-drop"
          onDragOver={(event) => {
            if (working) return
            event.preventDefault()
            setOver(true)
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault()
            setOver(false)
            void start(event.dataTransfer?.files?.[0])
          }}
          className={`grid justify-items-center gap-3 rounded-(--radius-card) px-6 py-8 text-center transition-colors duration-(--motion-fast) ${
            over ? 'bg-(--color-bg-pressed)' : 'bg-(--color-bg-sunken)'
          }`}
        >
          <FileUp className="size-7 text-(--color-text-sub)" strokeWidth={1.75} aria-hidden="true" />
          <input
            ref={input}
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            data-testid="sheet-csv-file"
            onChange={(event) => void start(event.target.files?.[0])}
          />
          <Button size="big" disabled={working} aria-busy={working || undefined} onClick={() => input.current?.click()}>
            {t('sheet.csv.import.choose')}
          </Button>
          <p className="text-small text-(--color-text-sub)">{t('sheet.csv.import.drop')}</p>
          <p className="text-caption text-muted-foreground">{t('sheet.csv.import.encoding')}</p>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor={checkId} className="flex items-start gap-3 text-ui">
            <input
              id={checkId}
              type="checkbox"
              className="mt-1 size-4 shrink-0 accent-(--color-text)"
              checked={formulas}
              disabled={working}
              aria-describedby={helpId}
              onChange={(e) => setFormulas(e.target.checked)}
              data-testid="sheet-csv-formulas"
            />
            <span>{t('sheet.csv.import.formulas')}</span>
          </label>
          <p id={helpId} className="pl-7 text-small text-(--color-text-sub)">
            {t('sheet.csv.import.formulasHelp')}
          </p>
        </div>
        <p className="min-h-5 text-small" aria-live="polite">
          {working ? t('sheet.csv.import.working') : ''}
        </p>
        {problem ? (
          <p role="alert" className="-mt-3 text-small text-destructive" data-testid="sheet-csv-problem">
            {problem}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
