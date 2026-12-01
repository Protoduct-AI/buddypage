// 文書の取り込み（T2b-11。SPEC v08 3章 T2b-11、2a 章 X14）の入口: 一覧の「新しく作る」から開く窓。
//
// - Markdown（.md）、Word（.docx）、書き出しの Markdown の束（.zip。T2b-10）から、**新しい文書**を作る。
// - **取り込みの部品は、ファイルを選んだ時にだけ読み込む**（`import('./run')`。`mammoth` は、その束の中だけ）。
// - ファイルは、ブラウザーの中で読む。送り先は、同じオリジンの API だけ（文書を作る・画像を上げる・本文を書く）。
// - 入れなかったもの・形を変えたものがあれば、窓の中に一覧で見せる（無ければ、すぐ文書を開く）。
// - キーボード: 窓は Radix の Dialog（焦点は窓の中、Esc で閉じる）。「ファイルを選ぶ」はふつうのボタン。終わったら、
//   結果の見出しに焦点を移す（読み上げが読む）。進み具合は、読み上げにも届く（aria-live）。
import { FileUp } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { type MessageKey, t } from '@/i18n'
import { currentOrgId } from '@/lib/current-org'
import { artifactPathFor } from '@/lib/kinds'
import { IMPORT_ACCEPT, ImportError, type ImportProblem, type ImportResult, type ImportStage } from './model'

type State =
  | { kind: 'idle' }
  | { kind: 'working'; stage: ImportStage }
  | { kind: 'error'; problem: ImportProblem }
  | { kind: 'done'; result: ImportResult }

const stageText = (stage: ImportStage): string => {
  switch (stage.stage) {
    case 'reading':
      return t('import.reading')
    case 'creating':
      return t('import.creating')
    case 'images':
      return t('import.images', { done: stage.done, total: stage.total })
    default:
      return t('import.writing')
  }
}

export function ImportDialog({
  open,
  onOpenChange,
  folderId,
  onCreated,
  returnFocus,
}: {
  open: boolean
  onOpenChange(open: boolean): void
  folderId?: string | null
  /** 文書ができた（一覧を読み直すなど）。 */
  onCreated?(): void
  /** 閉じた後の焦点の戻り先（開く前の焦点が無くなっていたとき。窓は trigger を持たないので、自分で戻す）。 */
  returnFocus?(): HTMLElement | null
}) {
  const navigate = useNavigate()
  const [state, setState] = useState<State>({ kind: 'idle' })
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const doneHeading = useRef<HTMLHeadingElement>(null)
  const working = state.kind === 'working'

  // 開く前の焦点（閉じた後に戻す。メニューから開いたときは、項目が消えるので returnFocus へ）。
  const opener = useRef<Element | null>(null)
  // 開き直したら、はじめから。
  useEffect(() => {
    if (open) {
      opener.current = document.activeElement
      setState({ kind: 'idle' })
    }
  }, [open])

  useEffect(() => {
    if (state.kind === 'done') doneHeading.current?.focus()
  }, [state.kind])

  const start = async (file: File | undefined) => {
    if (!file || working) return
    setState({ kind: 'working', stage: { stage: 'reading' } })
    try {
      const { runImport } = await import('./run')
      const result = await runImport({
        file,
        folderId,
        orgId: currentOrgId(),
        onStage: (stage) => setState({ kind: 'working', stage }),
      })
      onCreated?.()
      if (result.dropped.length === 0) {
        toast.success(t('import.done', { title: result.title || t('import.untitled') }))
        onOpenChange(false)
        navigate(artifactPathFor('doc', result.id))
        return
      }
      setState({ kind: 'done', result })
    } catch (err) {
      setState({ kind: 'error', problem: err instanceof ImportError ? err.problem : 'failed' })
    } finally {
      if (input.current) input.current.value = ''
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 取り込んでいる間は閉じない（途中で閉じると、何ができたか分からなくなる）。
        if (!next && working) return
        onOpenChange(next)
      }}
    >
      <DialogContent
        className="gap-5 sm:max-w-xl"
        showCloseButton={!working}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const back = opener.current
          const target =
            back instanceof HTMLElement && back.isConnected && back !== document.body ? back : returnFocus?.()
          target?.focus()
        }}
      >
        <div className="grid gap-2 pr-10">
          <DialogTitle className="text-h3">{t('import.title')}</DialogTitle>
          <DialogDescription className="text-(--color-text-sub)">{t('import.desc')}</DialogDescription>
        </div>

        {state.kind === 'done' ? (
          <div className="grid gap-4">
            <h3 ref={doneHeading} tabIndex={-1} className="font-semibold outline-none">
              {t('import.done', { title: state.result.title || t('import.untitled') })}
            </h3>
            <div className="rounded-(--radius-box) bg-(--color-bg-sunken) px-5 py-4">
              <p className="mb-2 text-small text-(--color-text-sub)">{t('import.droppedHead')}</p>
              <ul className="grid list-disc gap-1.5 pl-5" aria-label={t('import.droppedHead')}>
                {state.result.dropped.map((d) => (
                  <li key={d.kind}>{t(`import.dropped.${d.kind}` as MessageKey, { count: d.count })}</li>
                ))}
              </ul>
            </div>
            <div className="flex flex-wrap justify-end gap-2.5">
              <Button variant="secondary" onClick={() => onOpenChange(false)}>
                {t('import.close')}
              </Button>
              <Button
                onClick={() => {
                  onOpenChange(false)
                  navigate(artifactPathFor('doc', state.result.id))
                }}
              >
                {t('import.open')}
              </Button>
            </div>
          </div>
        ) : (
          // ファイルを落とす場所（同じことは、中のボタンでもできる）。
          <div
            data-testid="import-drop"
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
              accept={IMPORT_ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => void start(event.target.files?.[0])}
            />
            <Button
              size="big"
              disabled={working}
              aria-busy={working || undefined}
              onClick={() => input.current?.click()}
            >
              {t('import.choose')}
            </Button>
            <p className="text-small text-(--color-text-sub)">{t('import.drop')}</p>
            <p className="text-caption text-muted-foreground">{t('import.formats')}</p>
          </div>
        )}

        <p className="min-h-5 text-small" aria-live="polite">
          {state.kind === 'working' ? stageText(state.stage) : ''}
        </p>
        {state.kind === 'error' ? (
          <p role="alert" className="-mt-3 text-small text-destructive">
            {t(`import.error.${state.problem}` as MessageKey)}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
