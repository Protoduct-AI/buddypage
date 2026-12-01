// 公開の画面の「通報する」（TK-4。クラウド版だけ。答えに `reporting` があるときだけ出る）。
// 理由を選び、任意の書き添えを付けて `POST /s/~/report` に送る。印はヘッダー（`X-Link-Token`）だけ（道・本文に入れない）。
// 送ったら、結果を窓の中で知らせる（role="status"）。通報は公開を止めない（運営が確かめる）。
import { Flag } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

/** 画面が知っている理由（サーバーの並びのうち、これに入るものだけを出す）。 */
const KNOWN_REASONS = [
  'spam',
  'phishing',
  'malware',
  'sexual',
  'violence',
  'harassment',
  'illegal',
  'copyright',
  'other',
] as const
type Reason = (typeof KNOWN_REASONS)[number]
const isKnown = (r: unknown): r is Reason => typeof r === 'string' && (KNOWN_REASONS as readonly string[]).includes(r)

export const REPORT_NOTE_MAX = 1000

export type ReportOutcome = 'sent' | 'limited' | 'failed'

/** 通報を送る（テストが替えられるように、外に出してある）。 */
export async function sendReport(token: string, reason: string, note: string): Promise<ReportOutcome> {
  try {
    const res = await fetch('/s/~/report', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { 'content-type': 'application/json', 'X-Link-Token': token },
      body: JSON.stringify({ reason, note: note.trim() === '' ? null : note }),
    })
    if (res.status === 202) return 'sent'
    if (res.status === 429) return 'limited'
    return 'failed'
  } catch {
    return 'failed'
  }
}

export function ReportButton({
  reasons,
  token,
  send = sendReport,
}: {
  reasons: unknown
  token: string
  send?: typeof sendReport
}) {
  const ids = useId()
  const list = Array.isArray(reasons) ? reasons.filter(isKnown) : []
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<Reason | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ReportOutcome | 'missing' | null>(null)
  if (list.length === 0) return null

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!reason) {
      setResult('missing')
      return
    }
    setBusy(true)
    const outcome = await send(token, reason, note.slice(0, REPORT_NOTE_MAX))
    setBusy(false)
    setResult(outcome)
  }
  const message =
    result === 'sent'
      ? t('moderation.sent')
      : result === 'limited'
        ? t('moderation.limited')
        : result === 'failed'
          ? t('moderation.failed')
          : result === 'missing'
            ? t('moderation.chooseReason')
            : null

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setReason(null)
          setNote('')
          setResult(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" className="gap-1.5" data-slot="public-report">
          <Flag aria-hidden="true" className="size-4" />
          {t('moderation.report')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('moderation.reportTitle')}</DialogTitle>
          <DialogDescription>{t('moderation.reportLead')}</DialogDescription>
        </DialogHeader>
        {result === 'sent' ? (
          <>
            <p role="status" className="text-body">
              {message}
            </p>
            <DialogFooter>
              <DialogClose asChild>
                <Button>{t('ui.close')}</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form className="grid gap-5" onSubmit={submit} noValidate>
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-small font-medium">{t('moderation.reason')}</legend>
              <div role="radiogroup" aria-required="true" className="grid gap-1.5 sm:grid-cols-2">
                {list.map((r) => (
                  <label
                    key={r}
                    className={cn(
                      'inline-flex min-h-11 cursor-pointer items-center rounded-(--radius-full) px-4 text-body has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)',
                      reason === r ? 'bg-(--color-text) text-(--color-bg-paper) font-semibold' : 'bg-secondary',
                    )}
                  >
                    <input
                      type="radio"
                      name={`${ids}-reason`}
                      value={r}
                      checked={reason === r}
                      onChange={() => {
                        setReason(r)
                        if (result === 'missing') setResult(null)
                      }}
                      className="sr-only"
                    />
                    {t(`moderation.reason.${r}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-2">
              <label htmlFor={`${ids}-note`} className="text-small font-medium">
                {t('moderation.note')}
              </label>
              <textarea
                id={`${ids}-note`}
                value={note}
                maxLength={REPORT_NOTE_MAX}
                onChange={(e) => setNote(e.target.value)}
                aria-describedby={`${ids}-note-help`}
                className="min-h-24 w-full rounded-(--radius-box) border border-(--color-line-input) bg-background px-4 py-3 text-body outline-none focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
              />
              <p id={`${ids}-note-help`} className="text-caption text-muted-foreground">
                {t('moderation.noteHelp')}
              </p>
            </div>
            {message ? (
              <p role="status" className="text-small text-destructive">
                {message}
              </p>
            ) : null}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="secondary">
                  {t('moderation.cancel')}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={busy}>
                {busy ? t('moderation.sending') : t('moderation.send')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
